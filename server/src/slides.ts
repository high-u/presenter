import fs from "node:fs";
import path from "node:path";

export interface SlideEntry {
  slide: number;
  file: string;
}

export function listSlides(slidesDir: string): SlideEntry[] {
  return fs
    .readdirSync(slidesDir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && /\.pdf$/i.test(entry.name))
    .map((entry) => entry.name)
    .sort((a, b) => a.localeCompare(b))
    .map((file, index) => ({ slide: index + 1, file }));
}

export function resolveSlidePath(
  slidesDir: string,
  file: string,
): string | null {
  if (
    file === "" ||
    file !== path.basename(file) ||
    file.includes("\\") ||
    !/\.pdf$/i.test(file)
  ) {
    return null;
  }
  const resolved = path.join(slidesDir, file);
  if (!fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) {
    return null;
  }
  return resolved;
}
