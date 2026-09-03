self.onmessage = () => {
  (self as unknown as Worker).postMessage("pong");
};
