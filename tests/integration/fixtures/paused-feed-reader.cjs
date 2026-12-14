const { get } = require('node:http');

// Node's IncomingMessage decodes HTTP chunk framing. Pause its underlying
// TCP socket as soon as the first complete SSE batch reaches the reader.
const request = get(process.argv[2], response => {
  const received = [];
  let bytes = 0;
  response.setEncoding('utf8');
  response.on('data', function consume(chunk) {
    received.push(chunk);
    bytes += Buffer.byteLength(chunk);
    if (bytes > 1024 * 1024) throw new Error('Incomplete first feed batch');
    const text = received.join('');
    const end = text.indexOf('\n\n');
    if (end < 0) return;
    response.pause();
    response.socket.pause();
    response.off('data', consume);
    process.stdout.write(text.slice(0, end) + '\n\n');
  });
});
request.on('error', error => { throw error; });
