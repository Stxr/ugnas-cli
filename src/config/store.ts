import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { NasProfile, UgnasConfigFile } from "../types.js";

export function getConfigPath(): string {
  if (process.env.UGNAS_CONFIG_PATH) {
    return path.resolve(process.env.UGNAS_CONFIG_PATH);
  }
  return path.join(os.homedir(), ".config", "ugnas", "config.json");
}

function createEmptyConfig(): UgnasConfigFile {
  return {
    version: 1,
    defaultProfile: "default",
    clientId: crypto.randomUUID().replace(/-/g, ""),
    profiles: {},
  };
}

export function loadConfig(): UgnasConfigFile {
  const configPath = getConfigPath();
  if (!fs.existsSync(configPath)) {
    return createEmptyConfig();
  }
  try {
    const raw = fs.readFileSync(configPath, "utf8");
    const parsed = JSON.parse(raw) as Partial<UgnasConfigFile>;
    return {
      version: parsed.version ?? 1,
      defaultProfile: parsed.defaultProfile || "default",
      clientId: parsed.clientId || crypto.randomUUID().replace(/-/g, ""),
      profiles: parsed.profiles && typeof parsed.profiles === "object" ? parsed.profiles : {},
    };
  } catch {
    return createEmptyConfig();
  }
}

export function saveConfig(config: UgnasConfigFile): void {
  const configPath = getConfigPath();
  const dir = path.dirname(configPath);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  fs.writeFileSync(configPath, `${JSON.stringify(config, null, 2)}\n`, {
    encoding: "utf8",
    mode: 0o600,
  });
  try {
    fs.chmodSync(configPath, 0o600);
  } catch {
    // Ignore on filesystems that don't support POSIX chmod
  }
}

export function resolveProfile(
  profileName?: string,
): { config: UgnasConfigFile; name: string; profile?: NasProfile } {
  const config = loadConfig();
  const name = profileName || process.env.UGNAS_PROFILE || config.defaultProfile || "default";
  return {
    config,
    name,
    profile: config.profiles[name],
  };
}

export function upsertProfile(profile: NasProfile, setDefault = false): UgnasConfigFile {
  const config = loadConfig();
  config.profiles[profile.name] = {
    ...config.profiles[profile.name],
    ...profile,
    updatedAt: new Date().toISOString(),
  };
  if (setDefault || Object.keys(config.profiles).length === 1) {
    config.defaultProfile = profile.name;
  }
  saveConfig(config);
  return config;
}

export function clearProfileSession(profileName?: string): UgnasConfigFile {
  const { config, name, profile } = resolveProfile(profileName);
  if (profile) {
    delete profile.token;
    delete profile.tokenId;
    delete profile.enPublicKey;
    profile.updatedAt = new Date().toISOString();
    config.profiles[name] = profile;
    saveConfig(config);
  }
  return config;
}
