// The built-in sandbox plugins (docs/spec/plugin-api.md §17.2 step 3): docker, boxd, host (This Mac), and the test fakes.
// Their seams' descriptors, in the plugins' load order (docker, boxd, the fakes, then host: by name where nothing else
// orders them), are the sandbox registry (src/providers/registry.ts DESCRIPTORS); clients see the listed ones in that
// order: docker, boxd, host.
import { sandboxBoxd } from "./sandbox-boxd";
import { sandboxDocker } from "./sandbox-docker";
import { sandboxFake, sandboxFakeHost } from "./sandbox-fake";
import { sandboxHost } from "./sandbox-host";

export const SANDBOX_BUILTINS = [sandboxDocker, sandboxBoxd, sandboxHost, sandboxFake, sandboxFakeHost] as const;
