/** Bindings the Worker declares, as the test harness supplies them. */
interface PluginTestEnv {
  PLUGIN_SECRET: string;
  PINATA_JWT: string;
  PIN_INDEX: KVNamespace;
  IPFS_GATEWAY: string;
}

declare global {
  namespace Cloudflare {
    interface Env extends PluginTestEnv {}
  }
}

declare module 'cloudflare:workers' {
  interface ProvidedEnv extends PluginTestEnv {}
}
