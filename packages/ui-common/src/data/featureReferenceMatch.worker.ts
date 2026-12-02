import {
  createReferenceMatchHandler,
  type ReferenceMatchMessage,
} from "./featureReferenceMatchWorker";

const handleMessage = createReferenceMatchHandler((result) =>
  self.postMessage(result),
);
self.onmessage = (event: MessageEvent<ReferenceMatchMessage>) =>
  handleMessage(event.data);
