import type { ITheme } from "@xterm/xterm";

export type ThemeId = "midnight" | "tokyo-night" | "dracula" | "emerald" | "light";

export interface AppTheme {
  id: ThemeId;
  label: string;
  swatch: string;
  xterm: ITheme;
}

export const THEMES: AppTheme[] = [
  {
    id: "midnight",
    label: "Midnight Ocean",
    swatch: "#38bdf8",
    xterm: {
      background: "#0a0e14",
      foreground: "#e2e8f0",
      cursor: "#38bdf8",
      selectionBackground: "rgba(56, 189, 248, 0.3)",
      black: "#1e293b",
      red: "#f87171",
      green: "#4ade80",
      yellow: "#fbbf24",
      blue: "#60a5fa",
      magenta: "#c084fc",
      cyan: "#22d3ee",
      white: "#f1f5f9",
    },
  },
  {
    id: "tokyo-night",
    label: "Tokyo Night",
    swatch: "#7aa2f7",
    xterm: {
      background: "#16161e",
      foreground: "#c0caf5",
      cursor: "#7aa2f7",
      selectionBackground: "rgba(122, 162, 247, 0.28)",
      black: "#15161e",
      red: "#f7768e",
      green: "#9ece6a",
      yellow: "#e0af68",
      blue: "#7aa2f7",
      magenta: "#bb9af7",
      cyan: "#7dcfff",
      white: "#a9b1d6",
    },
  },
  {
    id: "dracula",
    label: "Dracula",
    swatch: "#bd93f9",
    xterm: {
      background: "#1e1f29",
      foreground: "#f8f8f2",
      cursor: "#bd93f9",
      selectionBackground: "rgba(189, 147, 249, 0.3)",
      black: "#21222c",
      red: "#ff5555",
      green: "#50fa7b",
      yellow: "#f1fa8c",
      blue: "#bd93f9",
      magenta: "#ff79c6",
      cyan: "#8be9fd",
      white: "#f8f8f2",
    },
  },
  {
    id: "emerald",
    label: "Emerald Matrix",
    swatch: "#10b981",
    xterm: {
      background: "#060d0a",
      foreground: "#d1fae5",
      cursor: "#10b981",
      selectionBackground: "rgba(16, 185, 129, 0.28)",
      black: "#0f241c",
      red: "#f87171",
      green: "#34d399",
      yellow: "#fbbf24",
      blue: "#38bdf8",
      magenta: "#a78bfa",
      cyan: "#2dd4bf",
      white: "#ecfdf5",
    },
  },
  {
    id: "light",
    label: "Daylight",
    swatch: "#0284c7",
    xterm: {
      background: "#ffffff",
      foreground: "#0f172a",
      cursor: "#0284c7",
      selectionBackground: "rgba(2, 132, 199, 0.2)",
      black: "#0f172a",
      red: "#dc2626",
      green: "#16a34a",
      yellow: "#ca8a04",
      blue: "#2563eb",
      magenta: "#9333ea",
      cyan: "#0891b2",
      white: "#475569",
    },
  },
];

export function getTheme(id: string): AppTheme {
  return THEMES.find((t) => t.id === id) || THEMES[0];
}
