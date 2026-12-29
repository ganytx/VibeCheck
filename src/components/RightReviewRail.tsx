import type {
  AgentToolTrace,
  AuditReport,
  DiffHistoryEntry,
  DiffMode,
  FileNode,
  FunctionalDomain,
  GitCommitInfo,
  ProjectGraph,
  SymbolGroup,
  SymbolNode,
} from '../../shared/types';
import { AuditPanel } from './AuditPanel';
import { DiffHistoryPanel } from './DiffHistoryPanel';
import { ShishanPanel } from './ShishanPanel';
import { StarInspectorSidebar } from './StarInspectorSidebar';
import type { StarColorMode } from './StarMapCanvas';

export type MainTab = 'graph' | 'diff' | 'review';
export type ReviewSubTab = 'audit' | 'shishan';

interface RightReviewRailProps {
  workspaceView: 'map' | 'flow';
  mainTab: MainTab;
  onChangeMainTab: (tab: MainTab) => void;
  reviewSubTab: ReviewSubTab;
  onChangeReviewSubTab: (sub: ReviewSubTab) => void;
  graph: ProjectGraph | null;
  activeRepoPath: string;
  diffMode: DiffMode;
  baseRef: string;
  targetRef: string;
  changedCount: number;
  searchQuery: string;
  onChangeSearchQuery: (q: string) => void;
  colorMode: StarColorMode;
  onChangeColorMode: (mode: StarColorMode) => void;
  diffOnly: boolean;
  onChangeDiffOnly: (val: boolean) => void;
  clusterIds: string[];
  selectedClusterId: string | null;
  onToggleCluster: (id: string | null) => void;
  drillFile: FileNode | null;
  selectedDomain: FunctionalDomain | null;
  selectedSymbolGroup: SymbolGroup | null;
  selectedFile: FileNode | null;
  selectedSymbol: SymbolNode | null;
  incomingFiles: string[];
  interpretingDomain: boolean;
  loadingFileDetail: boolean;
  diffHistory: DiffHistoryEntry[];
  commits: GitCommitInfo[];
  replayEntry: DiffHistoryEntry | null;
  enriching: boolean;
  savingSnap: boolean;
  userRequirementInput: string;
  onChangeUserRequirementInput: (val: string) => void;
  aiReportInput: string;
  onChangeReportInput: (val: string) => void;
  auditing: boolean;
  auditSteps: AgentToolTrace[];
  latestAudit: AuditReport | null;
  llmEnabled: boolean;
  onEnterDomain: (domainId: string) => void;
  onInterpretDomain: (domainId: string) => void;
  onEnterSymbolGroup: (groupId: string) => void;
  onSelectSymbolInGroup: (groupId: string, symbolId: string) => void;
  onDrillDownFile: (fileId: string) => void;
  onAnalyzeFileDetail: (fileId: string, force: boolean) => void;
  onFocusFile: (fileId: string) => void;
  onQuickEdit: (filePath: string, line: number, label?: string) => void;
  onOpenExternalEditor: (filePath: string, line: number) => void;
  onOpenInLogicGraph: (filePath: string, symbolName?: string) => void;
  onRunDiffInterpret: () => void;
  onSaveSnapshot: () => void;
  onSelectReplay: (entry: DiffHistoryEntry | null) => void;
  onInspectCommit: (commitHash: string) => void;
  onRunAudit: () => void;
  onShowShishanOverlay: () => void;
  onGenerateFixPrompt: (fileId?: string) => Promise<string>;
}

export function RightReviewRail(props: RightReviewRailProps) {
  const {
    workspaceView,
    mainTab,
    onChangeMainTab,
    reviewSubTab,
    onChangeReviewSubTab,
    graph,
    changedCount,
  } = props;

  const tabs: ReadonlyArray<[MainTab, string, number, string]> = [
    ['graph', workspaceView === 'flow' ? '详情' : '星图', 0, ''],
    ['diff', '变化', changedCount, 'bg-[#2e2414] text-[#e09145]'],
    ['review', '审查', graph?.health.dangerFiles.length || 0, 'bg-[#3a2022] text-[#e08b8b]'],
  ];

  return (
    <aside className="flex w-[340px] shrink-0 flex-col border-l border-[#1d2028] bg-[#111216]">
      <div className="grid shrink-0 grid-cols-3 border-b border-[#1d2028] bg-[#0e1014] p-1 text-[11.5px]">
        {tabs.map(([tabId, label, badgeCount, badgeStyle]) => (
          <button
            key={tabId}
            type="button"
            onClick={() => onChangeMainTab(tabId)}
            className={`flex items-center justify-center gap-1 rounded py-1.5 font-medium transition cursor-pointer ${
              mainTab === tabId
                ? 'bg-[#1c202a] text-[#f1f3f7]'
                : 'text-[#7d8390] hover:text-[#cfd4dc]'
            }`}
          >
            <span>{label}</span>
            {badgeCount > 0 && (
              <span className={`rounded px-1 font-mono text-[9.5px] ${badgeStyle}`}>
                {badgeCount}
              </span>
            )}
          </button>
        ))}
      </div>

      <div className="min-h-0 flex-1 overflow-hidden">
        {mainTab === 'graph' && (
          <StarInspectorSidebar
            graph={graph}
            workspaceView={workspaceView}
            activeRepoPath={props.activeRepoPath}
            changedCount={changedCount}
            searchQuery={props.searchQuery}
            onChangeSearchQuery={props.onChangeSearchQuery}
            colorMode={props.colorMode}
            onChangeColorMode={props.onChangeColorMode}
            diffOnly={props.diffOnly}
            onChangeDiffOnly={props.onChangeDiffOnly}
            clusterIds={props.clusterIds}
            selectedClusterId={props.selectedClusterId}
            onToggleCluster={props.onToggleCluster}
            drillFile={props.drillFile}
            selectedDomain={props.selectedDomain}
            selectedSymbolGroup={props.selectedSymbolGroup}
            selectedFile={props.selectedFile}
            selectedSymbol={props.selectedSymbol}
            incomingFiles={props.incomingFiles}
            interpretingDomain={props.interpretingDomain}
            loadingFileDetail={props.loadingFileDetail}
            onEnterDomain={props.onEnterDomain}
            onInterpretDomain={props.onInterpretDomain}
            onEnterSymbolGroup={props.onEnterSymbolGroup}
            onSelectSymbolInGroup={props.onSelectSymbolInGroup}
            onDrillDownFile={props.onDrillDownFile}
            onAnalyzeFileDetail={props.onAnalyzeFileDetail}
            onFocusFile={props.onFocusFile}
            onQuickEdit={props.onQuickEdit}
            onOpenExternalEditor={props.onOpenExternalEditor}
            onOpenInLogicGraph={props.onOpenInLogicGraph}
          />
        )}

        {mainTab === 'diff' && (
          <DiffHistoryPanel
            repoPath={props.activeRepoPath}
            diffMode={props.diffMode}
            baseRef={props.diffMode === 'custom' ? props.baseRef : undefined}
            targetRef={props.diffMode === 'custom' ? props.targetRef : undefined}
            graph={graph}
            diffHistory={props.diffHistory}
            commits={props.commits}
            replayEntry={props.replayEntry}
            enriching={props.enriching}
            savingSnap={props.savingSnap}
            onRunDiffInterpret={props.onRunDiffInterpret}
            onSaveSnapshot={props.onSaveSnapshot}
            onSelectReplay={props.onSelectReplay}
            onInspectCommit={props.onInspectCommit}
            onFocusFile={props.onFocusFile}
            onQuickEditFile={props.onQuickEdit}
          />
        )}

        {mainTab === 'review' && (
          <div className="flex h-full flex-col overflow-hidden">
            <div className="grid shrink-0 grid-cols-2 border-b border-[#1f222b] px-3 pt-2.5 text-[11.5px]">
              {(
                [
                  ['audit', '防糊弄核验'],
                  ['shishan', '史山评估'],
                ] as const
              ).map(([sub, label]) => (
                <button
                  key={sub}
                  type="button"
                  onClick={() => onChangeReviewSubTab(sub)}
                  className={`border-b-2 pb-2 font-medium transition cursor-pointer ${
                    reviewSubTab === sub
                      ? 'border-[#3b82f6] text-[#f1f3f7]'
                      : 'border-transparent text-[#737885] hover:text-[#cfd4dc]'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>

            <div className="min-h-0 flex-1 overflow-y-auto p-3.5">
              {reviewSubTab === 'audit' && (
                <AuditPanel
                  userRequirementInput={props.userRequirementInput}
                  onChangeUserRequirementInput={props.onChangeUserRequirementInput}
                  aiReportInput={props.aiReportInput}
                  onChangeReportInput={props.onChangeReportInput}
                  auditing={props.auditing}
                  auditSteps={props.auditSteps}
                  latestAudit={props.latestAudit}
                  llmEnabled={props.llmEnabled}
                  onRunAudit={props.onRunAudit}
                  onFocusFile={props.onFocusFile}
                />
              )}
              {reviewSubTab === 'shishan' && (
                <ShishanPanel
                  graph={graph}
                  onShowShishanOverlay={props.onShowShishanOverlay}
                  onFocusFile={props.onFocusFile}
                  onDrillDownFile={props.onDrillDownFile}
                  onGenerateFixPrompt={props.onGenerateFixPrompt}
                />
              )}
            </div>
          </div>
        )}
      </div>
    </aside>
  );
}
