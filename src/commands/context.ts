import type { Command } from "commander";
import { UgosApiError, UgosClient } from "../client/ugos.js";
import { resolveProfile, upsertProfile } from "../config/store.js";
import { c } from "../format/display.js";
import type { NasProfile } from "../types.js";

export interface GlobalOptions {
  profile?: string;
  host?: string;
  json?: boolean;
  insecure?: boolean;
}

export function getGlobalOptions(cmd: Command): GlobalOptions {
  return cmd.optsWithGlobals<GlobalOptions>();
}

export function createClientFromContext(
  cmd: Command,
  opts: { requireAuth?: boolean } = {},
): {
  client: UgosClient;
  profileName: string;
  profile?: NasProfile;
  globalOpts: GlobalOptions;
} {
  const globalOpts = getGlobalOptions(cmd);
  const { config, name, profile } = resolveProfile(globalOpts.profile);
  const host = globalOpts.host || process.env.UGNAS_HOST || profile?.host;

  if (!host) {
    throw new Error(
      `No NAS host configured for profile "${name}". Run \`ugnas login --host http://nas.local:9999 --user <user>\` or pass --host.`,
    );
  }

  const requireAuth = opts.requireAuth ?? true;
  if (requireAuth && (!profile?.token || !profile?.enPublicKey)) {
    throw new Error(
      `Profile "${name}" is not logged in. Run \`ugnas login --host ${host} --user <user>\` first.`,
    );
  }

  const client = new UgosClient({
    host,
    token: profile?.token,
    tokenId: profile?.tokenId,
    tokenWhere: profile?.tokenWhere ?? "header",
    enPublicKey: profile?.enPublicKey,
    clientId: config.clientId,
    insecure: globalOpts.insecure ?? profile?.insecure ?? false,
  });

  return { client, profileName: name, profile, globalOpts };
}

export function rememberDeviceMetadata(
  profileName: string,
  meta: { mac?: string; model?: string; nasName?: string },
): void {
  const { profile } = resolveProfile(profileName);
  if (!profile) return;
  const changed =
    (meta.mac && meta.mac !== profile.mac) ||
    (meta.model && meta.model !== profile.model) ||
    (meta.nasName && meta.nasName !== profile.nasName);
  if (!changed) return;

  upsertProfile({
    ...profile,
    mac: meta.mac ?? profile.mac,
    model: meta.model ?? profile.model,
    nasName: meta.nasName ?? profile.nasName,
  });
}

export function outputJson(data: unknown): void {
  console.log(JSON.stringify(data, null, 2));
}

export function runAction<TArgs extends unknown[]>(
  fn: (...args: TArgs) => Promise<void>,
): (...args: TArgs) => Promise<void> {
  return async (...args: TArgs) => {
    try {
      await fn(...args);
    } catch (err) {
      if (err instanceof UgosApiError) {
        console.error(
          `${c.red("Error")} [${err.endpoint}] (code ${err.code}, HTTP ${err.httpStatus}): ${err.message}`,
        );
      } else if (err instanceof Error) {
        console.error(`${c.red("Error")}: ${err.message}`);
      } else {
        console.error(`${c.red("Error")}:`, err);
      }
      process.exitCode = 1;
    }
  };
}
