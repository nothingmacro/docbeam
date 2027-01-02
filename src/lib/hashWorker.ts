import { sha256 } from 'js-sha256';

type HashWorkerRequest =
  | { type: 'init' }
  | { type: 'update'; data: Uint8Array }
  | { type: 'digest'; reqId: number };

type HashWorkerResponse = {
  type: 'digest';
  reqId: number;
  hex: string;
};

let hasher = sha256.create();

self.onmessage = (event: MessageEvent<HashWorkerRequest>) => {
  const msg = event.data;
  if (!msg) return;

  if (msg.type === 'init') {
    hasher = sha256.create();
    return;
  }

  if (msg.type === 'update') {
    hasher.update(msg.data);
    return;
  }

  if (msg.type === 'digest') {
    const response: HashWorkerResponse = {
      type: 'digest',
      reqId: msg.reqId,
      hex: hasher.hex(),
    };
    self.postMessage(response);
  }
};
