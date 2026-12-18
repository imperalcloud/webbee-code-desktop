import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export const DEFAULT_REPO = 'imperalcloud/webbee-code-desktop';

export const ARTIFACT_PLATFORM_MAP = [
  {
    platform: 'windows-x86_64',
    filename: 'Webbee-Desktop-windows-x86_64-portable.exe',
  },
  {
    platform: 'windows-aarch64',
    filename: 'Webbee-Desktop-windows-aarch64-portable.exe',
  },
  {
    platform: 'darwin-aarch64',
    filename: 'Webbee-Desktop-darwin-aarch64.app.tar.gz',
  },
  {
    platform: 'darwin-x86_64',
    filename: 'Webbee-Desktop-darwin-x86_64.app.tar.gz',
  },
  {
    platform: 'linux-x86_64',
    filename: 'Webbee-Desktop-linux-x86_64.AppImage',
  },
  {
    platform: 'linux-aarch64',
    filename: 'Webbee-Desktop-linux-aarch64.AppImage',
  },
];

export const INSTALLER_ARTIFACT_MAP = [
  {
    key: 'windows-x86_64-nsis',
    platform: 'windows-x86_64',
    format: 'nsis',
    filename: 'Webbee-Desktop-windows-x86_64-setup.exe',
  },
  {
    key: 'windows-x86_64-msi',
    platform: 'windows-x86_64',
    format: 'msi',
    filename: 'Webbee-Desktop-windows-x86_64.msi',
  },
  {
    key: 'darwin-aarch64-dmg',
    platform: 'darwin-aarch64',
    format: 'dmg',
    filename: 'Webbee-Desktop-darwin-aarch64.dmg',
  },
  {
    key: 'darwin-x86_64-dmg',
    platform: 'darwin-x86_64',
    format: 'dmg',
    filename: 'Webbee-Desktop-darwin-x86_64.dmg',
  },
  {
    key: 'linux-x86_64-deb',
    platform: 'linux-x86_64',
    format: 'deb',
    filename: 'Webbee-Desktop-linux-x86_64.deb',
  },
  {
    key: 'linux-x86_64-rpm',
    platform: 'linux-x86_64',
    format: 'rpm',
    filename: 'Webbee-Desktop-linux-x86_64.rpm',
  },
  // Linux ARM64 (Raspberry Pi 4/5, Asahi Linux): a system package there updates from these
  {
    key: 'linux-aarch64-deb',
    platform: 'linux-aarch64',
    format: 'deb',
    filename: 'Webbee-Desktop-linux-aarch64.deb',
  },
  {
    key: 'linux-aarch64-rpm',
    platform: 'linux-aarch64',
    format: 'rpm',
    filename: 'Webbee-Desktop-linux-aarch64.rpm',
  },
];

export function sha256File(filePath) {
  const hash = crypto.createHash('sha256');
  const fd = fs.openSync(filePath, 'r');
  try {
    const buf = Buffer.allocUnsafe(64 * 1024);
    let bytesRead = 0;
    while ((bytesRead = fs.readSync(fd, buf, 0, buf.length, null)) > 0) {
      hash.update(buf.subarray(0, bytesRead));
    }
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest('hex');
}

export function normalizeVersion(raw) {
  const trimmed = String(raw || '').trim();
  const clean = trimmed.replace(/^[vV]/, '');
  if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/.test(clean)) {
    throw new Error(`Invalid SemVer version: "${raw}"`);
  }
  return clean;
}

export function buildReleaseManifest({
  version,
  tag,
  repo = DEFAULT_REPO,
  artifactsDir,
  notes = '',
  pubDate = new Date().toISOString(),
  requirePlatforms = [],
  requireInstallers = [],
}) {
  const cleanVersion = normalizeVersion(version);
  const releaseTag = String(tag || `v${cleanVersion}`).trim();
  const cleanRepo = String(repo || DEFAULT_REPO).trim();

  if (!artifactsDir || !fs.existsSync(artifactsDir)) {
    throw new Error(`Artifacts directory does not exist: ${artifactsDir}`);
  }

  const entries = fs.readdirSync(artifactsDir);
  for (const entry of entries) {
    const lower = entry.toLowerCase();
    if (
      lower.includes('screenshot') ||
      lower.endsWith('.png') ||
      lower.endsWith('.jpg') ||
      lower.endsWith('.jpeg') ||
      lower.endsWith('.log')
    ) {
      throw new Error(`Forbidden screenshot/image/log artifact detected in release directory: ${entry}`);
    }
  }

  const platforms = {};
  const installers = {};
  const checksumLines = [];

  for (const item of ARTIFACT_PLATFORM_MAP) {
    const filePath = path.join(artifactsDir, item.filename);
    if (!fs.existsSync(filePath)) {
      continue;
    }
    const stat = fs.statSync(filePath);
    if (!stat.isFile() || stat.size === 0) {
      throw new Error(`Artifact is empty or not a regular file: ${item.filename}`);
    }
    const sha256 = sha256File(filePath);
    platforms[item.platform] = {
      url: `https://github.com/${cleanRepo}/releases/download/${releaseTag}/${item.filename}`,
      sha256,
      size: stat.size,
    };
    checksumLines.push(`${sha256}  ${item.filename}`);
  }

  for (const item of INSTALLER_ARTIFACT_MAP) {
    const filePath = path.join(artifactsDir, item.filename);
    if (!fs.existsSync(filePath)) {
      continue;
    }
    const stat = fs.statSync(filePath);
    if (!stat.isFile() || stat.size === 0) {
      throw new Error(`Installer artifact is empty or not a regular file: ${item.filename}`);
    }
    const sha256 = sha256File(filePath);
    installers[item.key] = {
      platform: item.platform,
      format: item.format,
      url: `https://github.com/${cleanRepo}/releases/download/${releaseTag}/${item.filename}`,
      sha256,
      size: stat.size,
    };
    checksumLines.push(`${sha256}  ${item.filename}`);
  }

  for (const required of requirePlatforms) {
    if (!platforms[required]) {
      throw new Error(`Missing required platform artifact in ${artifactsDir}: ${required}`);
    }
  }

  for (const required of requireInstallers) {
    if (!installers[required]) {
      throw new Error(`Missing required installer artifact in ${artifactsDir}: ${required}`);
    }
  }

  if (Object.keys(platforms).length === 0) {
    throw new Error(`No recognized release artifacts found in ${artifactsDir}`);
  }

  const manifest = {
    version: cleanVersion,
    pub_date: pubDate,
    notes: String(notes || '').trim() || `Webbee Desktop v${cleanVersion}`,
    platforms,
  };
  if (Object.keys(installers).length > 0) {
    manifest.installers = installers;
  }

  return {
    manifest,
    checksumsText: checksumLines.join('\n') + '\n',
  };
}

function parseCliArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (!token.startsWith('--')) continue;
    const key = token.slice(2);
    const next = argv[i + 1];
    if (next && !next.startsWith('--')) {
      args[key] = next;
      i += 1;
    } else {
      args[key] = 'true';
    }
  }
  return args;
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  const args = parseCliArgs(process.argv.slice(2));
  const version = args.version;
  const tag = args.tag || (version ? `v${String(version).replace(/^[vV]/, '')}` : '');
  const repo = args.repo || DEFAULT_REPO;
  const artifactsDir = args['artifacts-dir'] || args.dir;
  const outManifest = args.out || path.join(artifactsDir || '.', 'latest.json');
  const outChecksums = args.checksums || path.join(path.dirname(outManifest), 'SHA256SUMS.txt');
  const notes = args.notes || '';
  const requirePlatforms = args.require
    ? String(args.require)
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
    : [];
  const requireInstallers = args['require-installers']
    ? String(args['require-installers'])
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
    : [];

  const { manifest, checksumsText } = buildReleaseManifest({
    version,
    tag,
    repo,
    artifactsDir,
    notes,
    requirePlatforms,
    requireInstallers,
  });

  fs.mkdirSync(path.dirname(outManifest), { recursive: true });
  fs.writeFileSync(outManifest, JSON.stringify(manifest, null, 2) + '\n', 'utf8');
  fs.writeFileSync(outChecksums, checksumsText, 'utf8');
  const installerKeys = manifest.installers ? Object.keys(manifest.installers).join(', ') : 'none';
  console.log(
    `Generated ${outManifest} with platforms: ${Object.keys(manifest.platforms).join(', ')} | installers: ${installerKeys}`,
  );
}
