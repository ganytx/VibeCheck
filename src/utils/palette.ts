/**
 * Restrained, high-legibility matte palette inspired by Emerge & Obsidian Graph.
 * Zero neon cyan/magenta glow — harmonious muted tones on obsidian black (#07080a).
 */
export const CLUSTER_PALETTE = [
  '#d65c5c', // muted terracotta red
  '#6fb37f', // sage green
  '#5a9be6', // steel blue
  '#e09145', // warm ochre
  '#9d7cd8', // soft lavender
  '#56b6ae', // calm teal
  '#cf7da4', // dusty rose
  '#b8b263', // muted gold
  '#7b9bb8', // slate blue
  '#cc7c5e', // clay orange
];

export function getClusterColor(clusterId: string, allClusterIds: string[]): string {
  const idx = allClusterIds.indexOf(clusterId);
  if (idx >= 0) return CLUSTER_PALETTE[idx % CLUSTER_PALETTE.length];
  let hash = 0;
  for (let i = 0; i < clusterId.length; i++) {
    hash = (hash * 31 + clusterId.charCodeAt(i)) | 0;
  }
  return CLUSTER_PALETTE[Math.abs(hash) % CLUSTER_PALETTE.length];
}

export function hexToRgba(hex: string, alpha: number): string {
  const clean = hex.replace('#', '');
  const full =
    clean.length === 3
      ? clean
          .split('')
          .map((c) => c + c)
          .join('')
      : clean;
  const num = parseInt(full, 16);
  const r = (num >> 16) & 255;
  const g = (num >> 8) & 255;
  const b = num & 255;
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}
