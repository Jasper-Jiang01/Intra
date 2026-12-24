import type { IntraBridgeApi } from '../shared/ipc-types.ts';

declare global {
  interface Window {
    intra: IntraBridgeApi;
  }
}

export {};
