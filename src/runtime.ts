import { Platform, type App } from "obsidian";

// iPadOS can also report macOS. Native imports belong behind both checks.
export const mobile = Platform.isMobileApp || Platform.isMobile;
export const phone = mobile && (Platform.isPhone || !Platform.isTablet);
export const macCalendar = !mobile && Platform.isDesktopApp && Platform.isMacOS;
export const PROJECT_IMAGES: ReadonlySet<string> = new Set(["png", "jpg", "jpeg", "webp", "gif"]);
export const DASHBOARD_ROOT = "2. Deal Dashboard/";
export const PERSONAL_DIR = "00-System/DealHub";
export const TEAM_SYNC_PATH = /^(?:CDH Team\/)?[1-9]0-[^/]+\/Hub Mobile\//;
/** Both names: the system may speak English while the hub speaks Chinese. */
export const CALENDAR_PRIVACY = "「系统设置 → 隐私与安全（Privacy & Security）→ 完全磁盘访问权限（Full Disk Access）」";
export const NOTIFICATION_PRIVACY = "「系统设置 → 通知（Notifications）→ Obsidian」";
export const modKey = Platform.isMacOS || Platform.isIosApp ? "⌘" : "Ctrl";
export const shortcut = (key: string) => modKey === "⌘" ? `⌘⇧${key}` : `Ctrl+Shift+${key}`;

/** The host drops a write that does not fit without an error, so only reading it back proves it. */
export function storeLocal(app: App, key: string, value: unknown): boolean {
  try {
    app.saveLocalStorage(key, value);
    return JSON.stringify(app.loadLocalStorage(key)) === JSON.stringify(value);
  } catch { return false; }
}

/** Preserve the extension when shortening a camera filename or a pasted
 * heading. The date/ID prefix also prevents Windows device-name collisions. */
export function portableName(name: string, attachment = false): string {
  const clean = name.normalize("NFC").replace(/[\\/:*?"<>|\x00-\x1f\[\]#^]/g, "-").trim().replace(/[ .]+$/, "");
  const extension = attachment ? clean.match(/\.[a-z\d]{1,12}$/i)?.[0] ?? "" : "";
  const stem = clean.slice(0, clean.length - extension.length).slice(0, 64).replace(/[\ud800-\udbff]$/, "").replace(/[ .]+$/, "");
  return (stem || "记录") + extension;
}

/** Some embedded WebViews have getRandomValues but not randomUUID. */
export function uniqueId(): string {
  if (crypto.randomUUID) return crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 15) | 64;
  bytes[8] = (bytes[8] & 63) | 128;
  const hex = Array.from(bytes, b => b.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
