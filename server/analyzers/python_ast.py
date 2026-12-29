#!/usr/bin/env python3
"""
VibeCheck Python AST Static Analyzer
Reads JSON from stdin:
  {
    "root": "/abs/path/to/repo",
    "files": ["rel/path.py", ...],
    "inlineFiles": { "rel/path.py": "source code..." }
  }
Outputs JSON to stdout with parsed symbols, imports, internal/external calls,
cyclomatic complexity, nesting depth, and security/laziness findings.
"""

import ast
import json
import os
import re
import sys
from typing import Any, Dict, List, Optional, Set, Tuple


SECRET_VAR_RE = re.compile(
    r"(api[_-]?key|secret[_-]?key|password|passwd|access[_-]?token|auth[_-]?token|private[_-]?key)",
    re.IGNORECASE,
)
TODO_RE = re.compile(r"#\s*(TODO|FIXME|HACK|XXX|PLACEHOLDER)\b(.*)$", re.IGNORECASE)


def safe_unparse(node: Optional[ast.AST], fallback: str = "") -> str:
    if node is None:
        return fallback
    try:
        return ast.unparse(node)
    except Exception:
        return fallback


def get_first_line(text: Optional[str]) -> str:
    if not text:
        return ""
    for line in text.strip().splitlines():
        cleaned = line.strip()
        if cleaned:
            return cleaned[:140]
    return ""


def compute_cyclomatic(node: ast.AST) -> int:
    complexity = 1
    for child in ast.walk(node):
        if isinstance(
            child,
            (
                ast.If,
                ast.IfExp,
                ast.For,
                ast.AsyncFor,
                ast.While,
                ast.ExceptHandler,
                ast.With,
                ast.AsyncWith,
                ast.Assert,
            ),
        ):
            complexity += 1
        elif isinstance(child, ast.BoolOp):
            complexity += max(0, len(child.values) - 1)
        elif isinstance(child, ast.comprehension):
            complexity += 1 + len(child.ifs)
        elif hasattr(ast, "match_case") and isinstance(child, ast.match_case):
            complexity += 1
    return complexity


def compute_max_nesting(node: ast.AST) -> int:
    nesting_types = (
        ast.If,
        ast.For,
        ast.AsyncFor,
        ast.While,
        ast.Try,
        ast.With,
        ast.AsyncWith,
    )
    if hasattr(ast, "Match"):
        nesting_types = nesting_types + (ast.Match,)

    def _walk(curr: ast.AST, depth: int) -> int:
        best = depth
        for child in ast.iter_child_nodes(curr):
            # Do not descend into nested class/function definitions when measuring outer nesting
            if child is not node and isinstance(
                child, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)
            ):
                continue
            next_depth = depth + 1 if isinstance(child, nesting_types) else depth
            sub = _walk(child, next_depth)
            if sub > best:
                best = sub
        return best

    return _walk(node, 0)


def format_signature(node: ast.AST) -> str:
    if isinstance(node, ast.ClassDef):
        bases = [ast.unparse(b) for b in node.bases] if node.bases else []
        base_str = f"({', '.join(bases)})" if bases else ""
        return f"class {node.name}{base_str}"
    if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
        prefix = "async def" if isinstance(node, ast.AsyncFunctionDef) else "def"
        try:
            args_str = ast.unparse(node.args)
        except Exception:
            args_str = "..."
        ret = ""
        if node.returns is not None:
            try:
                ret = f" -> {ast.unparse(node.returns)}"
            except Exception:
                ret = ""
        return f"{prefix} {node.name}({args_str}){ret}"
    return ""


def count_params(node: ast.AST) -> int:
    if not isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
        return 0
    args = node.args
    names = [a.arg for a in args.posonlyargs + args.args + args.kwonlyargs]
    if names and names[0] in ("self", "cls"):
        names = names[1:]
    extra = (1 if args.vararg else 0) + (1 if args.kwarg else 0)
    return len(names) + extra


def is_stub_body(body: List[ast.stmt]) -> Optional[str]:
    stmts = list(body)
    # Strip leading docstring
    if (
        stmts
        and isinstance(stmts[0], ast.Expr)
        and isinstance(stmts[0].value, ast.Constant)
        and isinstance(stmts[0].value.value, str)
    ):
        stmts = stmts[1:]
    if not stmts:
        return "空函数体（仅有文档字符串）"
    if len(stmts) == 1:
        s = stmts[0]
        if isinstance(s, ast.Pass):
            return "占位实现 (pass)"
        if (
            isinstance(s, ast.Expr)
            and isinstance(s.value, ast.Constant)
            and s.value.value is Ellipsis
        ):
            return "占位实现 (...)"
        if isinstance(s, ast.Raise) and s.exc is not None:
            exc_text = safe_unparse(s.exc)
            if "NotImplementedError" in exc_text:
                return "未实现占位 (raise NotImplementedError)"
        if (
            isinstance(s, ast.Return)
            and (
                s.value is None
                or (isinstance(s.value, ast.Constant) and s.value.value is None)
            )
        ):
            return "仅返回 None 的疑似空实现"
    return None


def extract_calls(node: ast.AST, parent_class: Optional[str]) -> List[str]:
    calls: List[str] = []
    seen: Set[str] = set()

    def _visit(curr: ast.AST) -> None:
        for child in ast.iter_child_nodes(curr):
            if child is not node and isinstance(
                child, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)
            ):
                continue
            if isinstance(child, ast.Call):
                callee = None
                func = child.func
                if isinstance(func, ast.Name):
                    callee = func.id
                elif isinstance(func, ast.Attribute):
                    if (
                        isinstance(func.value, ast.Name)
                        and func.value.id in ("self", "cls")
                        and parent_class
                    ):
                        callee = f"{parent_class}.{func.attr}"
                    elif isinstance(func.value, ast.Name):
                        callee = f"{func.value.id}.{func.attr}"
                    else:
                        try:
                            full = ast.unparse(func)
                            if len(full) <= 60:
                                callee = full
                        except Exception:
                            callee = func.attr
                if callee and callee not in seen:
                    seen.add(callee)
                    calls.append(callee)
            _visit(child)

    _visit(node)
    return calls


def check_findings(
    file_path: str, source: str, tree: ast.AST
) -> List[Dict[str, Any]]:
    findings: List[Dict[str, Any]] = []
    lines = source.splitlines()

    def add_finding(
        line: int,
        severity: str,
        category: str,
        rule: str,
        message: str,
    ) -> None:
        snippet = lines[line - 1].strip()[:120] if 1 <= line <= len(lines) else ""
        findings.append(
            {
                "id": f"{file_path}:{line}:{rule}:{len(findings)}",
                "filePath": file_path,
                "line": line,
                "severity": severity,
                "category": category,
                "rule": rule,
                "message": message,
                "snippet": snippet,
            }
        )

    # 1. Comment-based TODO/FIXME/PLACEHOLDER detection
    for idx, line_text in enumerate(lines, start=1):
        m = TODO_RE.search(line_text)
        if m:
            tag = m.group(1).upper()
            detail = m.group(2).strip()
            add_finding(
                idx,
                "low" if tag == "TODO" else "medium",
                "laziness",
                f"comment-{tag.lower()}",
                f"残留 {tag} 标记{(': ' + detail[:60]) if detail else ''}",
            )

    # 2. AST-based security, laziness & smell detection
    for node in ast.walk(tree):
        if isinstance(node, ast.ExceptHandler):
            is_bare = node.type is None
            is_broad = (
                isinstance(node.type, ast.Name)
                and node.type.id in ("Exception", "BaseException")
            )
            swallowed = len(node.body) == 1 and (
                isinstance(node.body[0], ast.Pass)
                or (
                    isinstance(node.body[0], ast.Expr)
                    and isinstance(node.body[0].value, ast.Constant)
                    and node.body[0].value.value is Ellipsis
                )
            )
            if swallowed:
                add_finding(
                    node.lineno,
                    "high" if is_bare else "medium",
                    "laziness",
                    "swallowed-exception",
                    "吞掉异常 (except: pass)，可能掩盖严重错误",
                )
            elif is_bare:
                add_finding(
                    node.lineno,
                    "medium",
                    "smell",
                    "bare-except",
                    "使用了裸 except: 捕获所有异常",
                )

        elif isinstance(node, ast.Call):
            func_name = ""
            if isinstance(node.func, ast.Name):
                func_name = node.func.id
            elif isinstance(node.func, ast.Attribute):
                try:
                    func_name = ast.unparse(node.func)
                except Exception:
                    func_name = node.func.attr

            if func_name in ("eval", "exec"):
                add_finding(
                    node.lineno,
                    "high",
                    "security",
                    f"dangerous-{func_name}",
                    f"调用了危险的动态执行函数 {func_name}()",
                )
            elif func_name == "os.system" or func_name.endswith(".system"):
                add_finding(
                    node.lineno,
                    "high",
                    "security",
                    "os-system",
                    "使用 os.system() 执行系统命令，存在命令注入风险",
                )
            elif "subprocess." in func_name:
                for kw in node.keywords:
                    if (
                        kw.arg == "shell"
                        and isinstance(kw.value, ast.Constant)
                        and kw.value.value is True
                    ):
                        add_finding(
                            node.lineno,
                            "high",
                            "security",
                            "subprocess-shell-true",
                            "subprocess 调用开启了 shell=True，存在命令注入风险",
                        )
            elif func_name in ("pickle.loads", "pickle.load"):
                add_finding(
                    node.lineno,
                    "high",
                    "security",
                    "insecure-pickle",
                    f"使用 {func_name}() 反序列化不可信数据存在 RCE 风险",
                )
            elif func_name == "yaml.load":
                has_safe = any(
                    kw.arg == "Loader"
                    and "Safe" in (ast.unparse(kw.value) if kw.value else "")
                    for kw in node.keywords
                )
                if not has_safe:
                    add_finding(
                        node.lineno,
                        "high",
                        "security",
                        "unsafe-yaml-load",
                        "yaml.load() 未指定 SafeLoader，存在反序列化漏洞风险",
                    )
            elif func_name.endswith(".execute") and node.args:
                arg0 = node.args[0]
                if isinstance(arg0, (ast.JoinedStr, ast.BinOp)):
                    add_finding(
                        node.lineno,
                        "high",
                        "security",
                        "sql-string-concat",
                        "SQL execute() 参数使用字符串拼接/f-string，存在 SQL 注入风险",
                    )
            else:
                for kw in node.keywords:
                    if (
                        kw.arg == "verify"
                        and isinstance(kw.value, ast.Constant)
                        and kw.value.value is False
                    ):
                        add_finding(
                            node.lineno,
                            "high",
                            "security",
                            "ssl-verify-disabled",
                            "关闭了 TLS/SSL 证书校验 (verify=False)",
                        )

        elif isinstance(node, ast.Assign):
            if (
                isinstance(node.value, ast.Constant)
                and isinstance(node.value.value, str)
                and len(node.value.value.strip()) >= 6
                and not node.value.value.strip().startswith(("$", "{", "ENV", "YOUR_"))
            ):
                for target in node.targets:
                    if isinstance(target, ast.Name) and SECRET_VAR_RE.search(target.id):
                        add_finding(
                            node.lineno,
                            "high",
                            "security",
                            "hardcoded-secret",
                            f"疑似硬编码敏感凭据: {target.id}",
                        )

        elif isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
            # Mutable default argument check
            for default in list(node.args.defaults) + [
                d for d in node.args.kw_defaults if d is not None
            ]:
                if isinstance(default, (ast.List, ast.Dict, ast.Set)):
                    add_finding(
                        node.lineno,
                        "medium",
                        "smell",
                        "mutable-default-arg",
                        f"函数 {node.name} 使用了可变默认参数 (list/dict/set)",
                    )
                    break

        elif isinstance(node, ast.Global):
            add_finding(
                node.lineno,
                "low",
                "smell",
                "global-state",
                f"使用了 global 全局状态修改 ({', '.join(node.names)})",
            )

    return findings


def analyze_file(file_path: str, source: str) -> Dict[str, Any]:
    lines = source.splitlines()
    loc = len(lines)
    code_lines = sum(
        1 for ln in lines if ln.strip() and not ln.strip().startswith("#")
    )

    try:
        tree = ast.parse(source, filename=file_path)
    except SyntaxError as exc:
        return {
            "filePath": file_path,
            "parseError": f"SyntaxError line {exc.lineno}: {exc.msg}",
            "loc": loc,
            "codeLines": code_lines,
            "docstring": "",
            "imports": [],
            "symbols": [],
            "findings": [
                {
                    "id": f"{file_path}:{exc.lineno or 1}:syntax-error",
                    "filePath": file_path,
                    "line": exc.lineno or 1,
                    "severity": "high",
                    "category": "security",
                    "rule": "syntax-error",
                    "message": f"Python 语法错误: {exc.msg}",
                }
            ],
        }

    mod_doc = ast.get_docstring(tree) or ""
    imports: List[Dict[str, Any]] = []
    import_alias_map: Dict[str, str] = {}

    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            for alias in node.names:
                local_name = alias.asname or alias.name.split(".")[0]
                import_alias_map[local_name] = alias.name
                imports.append(
                    {
                        "kind": "import",
                        "module": alias.name,
                        "names": [alias.name],
                        "level": 0,
                        "alias": local_name,
                    }
                )
        elif isinstance(node, ast.ImportFrom):
            mod = node.module or ""
            names = [a.name for a in node.names]
            for a in node.names:
                local_name = a.asname or a.name
                target_mod = f"{'.' * node.level}{mod}.{a.name}" if mod else f"{'.' * node.level}{a.name}"
                import_alias_map[local_name] = target_mod
            imports.append(
                {
                    "kind": "from",
                    "module": mod,
                    "names": names,
                    "level": node.level,
                }
            )

    file_findings = check_findings(file_path, source, tree)
    symbols: List[Dict[str, Any]] = []

    def process_function(
        fn: ast.AST, parent_class: Optional[str] = None
    ) -> Dict[str, Any]:
        assert isinstance(fn, (ast.FunctionDef, ast.AsyncFunctionDef))
        is_async = isinstance(fn, ast.AsyncFunctionDef)
        if parent_class:
            kind = "async_method" if is_async else "method"
            qname = f"{parent_class}.{fn.name}"
        else:
            kind = "async_function" if is_async else "function"
            qname = fn.name

        start_line = fn.lineno
        end_line = getattr(fn, "end_lineno", fn.lineno) or fn.lineno
        fn_loc = max(1, end_line - start_line + 1)
        cyc = compute_cyclomatic(fn)
        nesting = compute_max_nesting(fn)
        pcount = count_params(fn)
        doc = ast.get_docstring(fn) or ""
        decorators = [d_str for d in fn.decorator_list if (d_str := safe_unparse(d))]

        sym_findings = [
            f
            for f in file_findings
            if start_line <= f["line"] <= end_line
        ]

        # Detect stub/lazy function (ignore abstract methods or @overload or __init__ protocols)
        is_abstract = any(
            "abstractmethod" in d or "overload" in d for d in decorators
        )
        if not is_abstract:
            stub_reason = is_stub_body(fn.body)
            if stub_reason and not fn.name.startswith("__"):
                stub_finding = {
                    "id": f"{file_path}:{start_line}:stub-function:{qname}",
                    "filePath": file_path,
                    "line": start_line,
                    "severity": "medium",
                    "category": "laziness",
                    "rule": "stub-function",
                    "message": f"函数 {qname} 为{stub_reason}",
                    "snippet": lines[start_line - 1].strip()[:120]
                    if 1 <= start_line <= len(lines)
                    else "",
                }
                file_findings.append(stub_finding)
                sym_findings.append(stub_finding)

        calls = extract_calls(fn, parent_class)

        return {
            "id": f"{file_path}::{qname}",
            "name": fn.name,
            "qualifiedName": qname,
            "kind": kind,
            "parentClass": parent_class,
            "filePath": file_path,
            "startLine": start_line,
            "endLine": end_line,
            "signature": format_signature(fn),
            "docstring": doc,
            "summary": get_first_line(doc) or f"{kind.replace('_', ' ')} {qname}",
            "decorators": decorators,
            "calls": calls,
            "loc": fn_loc,
            "cyclomatic": cyc,
            "maxNesting": nesting,
            "paramCount": pcount,
            "findings": sym_findings,
        }

    for node in tree.body:
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
            symbols.append(process_function(node, None))
        elif isinstance(node, ast.ClassDef):
            start_line = node.lineno
            end_line = getattr(node, "end_lineno", node.lineno) or node.lineno
            cls_loc = max(1, end_line - start_line + 1)
            doc = ast.get_docstring(node) or ""
            decorators = [d_str for d in node.decorator_list if (d_str := safe_unparse(d))]
            bases = [b_str for b in node.bases if (b_str := safe_unparse(b))]

            methods = []
            for item in node.body:
                if isinstance(item, (ast.FunctionDef, ast.AsyncFunctionDef)):
                    methods.append(process_function(item, node.name))

            cls_cyc = sum(m["cyclomatic"] for m in methods) if methods else 1
            cls_nesting = max((m["maxNesting"] for m in methods), default=0)
            cls_findings = [
                f for f in file_findings if start_line <= f["line"] <= end_line
            ]

            symbols.append(
                {
                    "id": f"{file_path}::{node.name}",
                    "name": node.name,
                    "qualifiedName": node.name,
                    "kind": "class",
                    "filePath": file_path,
                    "startLine": start_line,
                    "endLine": end_line,
                    "signature": format_signature(node),
                    "docstring": doc,
                    "summary": get_first_line(doc)
                    or f"类 {node.name}（包含 {len(methods)} 个方法）",
                    "decorators": decorators,
                    "bases": bases,
                    "calls": [b for b in bases],
                    "loc": cls_loc,
                    "cyclomatic": cls_cyc,
                    "maxNesting": cls_nesting,
                    "paramCount": len(methods),
                    "findings": cls_findings,
                }
            )
            symbols.extend(methods)

            # Extract key class state attributes assigned on self.<attr> (e.g. in __init__)
            seen_attrs: Set[str] = set()
            for item in node.body:
                if isinstance(item, (ast.FunctionDef, ast.AsyncFunctionDef)) and item.name == "__init__":
                    for sub in ast.walk(item):
                        target_attr = None
                        ann_type = ""
                        if isinstance(sub, ast.Assign):
                            for t in sub.targets:
                                if (
                                    isinstance(t, ast.Attribute)
                                    and isinstance(t.value, ast.Name)
                                    and t.value.id == "self"
                                ):
                                    target_attr = t.attr
                        elif isinstance(sub, ast.AnnAssign):
                            t = sub.target
                            if (
                                isinstance(t, ast.Attribute)
                                and isinstance(t.value, ast.Name)
                                and t.value.id == "self"
                            ):
                                target_attr = t.attr
                                try:
                                    ann_type = ast.unparse(sub.annotation)
                                except Exception:
                                    ann_type = ""
                        if target_attr and target_attr not in seen_attrs:
                            seen_attrs.add(target_attr)
                            attr_line = getattr(sub, "lineno", item.lineno)
                            try:
                                sig_txt = ast.unparse(sub)[:90]
                            except Exception:
                                sig_txt = f"self.{target_attr}"
                            symbols.append(
                                {
                                    "id": f"{file_path}::var:{node.name}.{target_attr}",
                                    "name": target_attr,
                                    "qualifiedName": f"{node.name}.{target_attr}",
                                    "kind": "variable",
                                    "parentClass": node.name,
                                    "filePath": file_path,
                                    "startLine": attr_line,
                                    "endLine": attr_line,
                                    "signature": sig_txt,
                                    "docstring": "",
                                    "summary": f"{node.name} 实例状态变量 self.{target_attr}",
                                    "dataType": ann_type or "state",
                                    "scope": "class",
                                    "mutability": "state",
                                    "decorators": [],
                                    "calls": [],
                                    "loc": 1,
                                    "cyclomatic": 1,
                                    "maxNesting": 0,
                                    "paramCount": 0,
                                    "findings": [f for f in file_findings if f["line"] == attr_line],
                                }
                            )

        elif isinstance(node, (ast.Assign, ast.AnnAssign)):
            # Extract module-level constants / global variables
            var_name = None
            var_type = ""
            if isinstance(node, ast.Assign) and len(node.targets) == 1 and isinstance(node.targets[0], ast.Name):
                var_name = node.targets[0].id
            elif isinstance(node, ast.AnnAssign) and isinstance(node.target, ast.Name):
                var_name = node.target.id
                try:
                    var_type = ast.unparse(node.annotation)
                except Exception:
                    var_type = ""
            if var_name and not var_name.startswith("__"):
                is_const = var_name.isupper()
                try:
                    sig_txt = ast.unparse(node)[:90]
                except Exception:
                    sig_txt = var_name
                symbols.append(
                    {
                        "id": f"{file_path}::var:{var_name}",
                        "name": var_name,
                        "qualifiedName": var_name,
                        "kind": "variable",
                        "filePath": file_path,
                        "startLine": node.lineno,
                        "endLine": getattr(node, "end_lineno", node.lineno) or node.lineno,
                        "signature": sig_txt,
                        "docstring": "",
                        "summary": f"模块{'常量' if is_const else '全局变量'} {var_name}",
                        "dataType": var_type or ("const" if is_const else "var"),
                        "scope": "module",
                        "mutability": "constant" if is_const else "mutable",
                        "decorators": [],
                        "calls": [],
                        "loc": 1,
                        "cyclomatic": 1,
                        "maxNesting": 0,
                        "paramCount": 0,
                        "findings": [f for f in file_findings if f["line"] == node.lineno],
                    }
                )

    return {
        "filePath": file_path,
        "loc": loc,
        "codeLines": code_lines,
        "docstring": mod_doc,
        "summary": get_first_line(mod_doc),
        "imports": imports,
        "importAliasMap": import_alias_map,
        "symbols": symbols,
        "findings": file_findings,
    }


def main() -> None:
    # Always read/write UTF-8 bytes directly to avoid GBK/cp936 corruption on Chinese Windows
    raw_bytes = sys.stdin.buffer.read()
    raw = raw_bytes.decode("utf-8", errors="replace")
    if not raw.strip():
        sys.stdout.buffer.write(b'{"results": []}\n')
        sys.stdout.buffer.flush()
        return

    payload = json.loads(raw)
    root = payload.get("root", "")
    files: List[str] = payload.get("files", [])
    inline_files: Dict[str, str] = payload.get("inlineFiles", {})

    results: List[Dict[str, Any]] = []

    for rel_path in files:
        norm_rel = rel_path.replace("\\", "/")
        if norm_rel in inline_files:
            source = inline_files[norm_rel]
        else:
            abs_path = os.path.join(root, rel_path)
            try:
                with open(abs_path, "r", encoding="utf-8", errors="replace") as f:
                    source = f.read()
            except OSError as exc:
                results.append({"filePath": norm_rel, "error": str(exc)})
                continue
        results.append(analyze_file(norm_rel, source))

    # Also analyze any inlineFiles not listed in `files`
    listed = {p.replace("\\", "/") for p in files}
    for norm_rel, source in inline_files.items():
        norm_key = norm_rel.replace("\\", "/")
        if norm_key not in listed:
            results.append(analyze_file(norm_key, source))

    out_bytes = json.dumps({"results": results}, ensure_ascii=False).encode("utf-8")
    sys.stdout.buffer.write(out_bytes)
    sys.stdout.buffer.write(b"\n")
    sys.stdout.buffer.flush()


if __name__ == "__main__":
    main()
