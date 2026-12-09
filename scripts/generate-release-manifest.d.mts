export interface ReleasePlatformAsset {
  url: string;
  sha256: string;
  size: number;
}

export interface ReleaseInstallerAsset {
  platform: string;
  format: string;
  url: string;
  sha256: string;
  size: number;
}

export interface ReleaseManifest {
  version: string;
  pub_date: string;
  notes: string;
  platforms: Record<string, ReleasePlatformAsset>;
  installers?: Record<string, ReleaseInstallerAsset>;
}

export interface BuildReleaseManifestOptions {
  version: string;
  tag?: string;
  repo?: string;
  artifactsDir: string;
  notes?: string;
  pubDate?: string;
  requirePlatforms?: string[];
  requireInstallers?: string[];
}

export interface BuildReleaseManifestResult {
  manifest: ReleaseManifest;
  checksumsText: string;
}

export const DEFAULT_REPO: string;
export const ARTIFACT_PLATFORM_MAP: ReadonlyArray<{
  platform: string;
  filename: string;
}>;
export const INSTALLER_ARTIFACT_MAP: ReadonlyArray<{
  key: string;
  platform: string;
  format: string;
  filename: string;
}>;

export function sha256File(filePath: string): string;
export function normalizeVersion(raw: string): string;
export function buildReleaseManifest(
  options: BuildReleaseManifestOptions,
): BuildReleaseManifestResult;
