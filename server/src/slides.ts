import fs from "node:fs";
import path from "node:path";

export interface SlideEntry {
  slide: number;
  file: string;
}

/**
 * フォルダ直下の PDF をファイル名順に並べ、1 始まりの番号を付けて返す。
 * 呼ぶたびにフォルダを読むので、ファイルの追加や削除は再起動なしで反映される。
 */
export function listSlides(slidesDir: string): SlideEntry[] {
  return fs
    .readdirSync(slidesDir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && /\.pdf$/i.test(entry.name))
    .map((entry) => entry.name)
    .sort((a, b) => a.localeCompare(b))
    .map((file, index) => ({ slide: index + 1, file }));
}

/**
 * ファイル名から、フォルダ直下の PDF のパスを返す。
 * フォルダの外や直下以外を指す名前、存在しないファイルは null を返す。
 */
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
