/**
 * Test double for llama-server. Accepts the same --port/--api-key flags and
 * implements /health plus /v1/chat/completions (JSON and SSE). Used only by
 * scripts/llm-runtime-test.ts; never shipped to users.
 */
const http = require('node:http');

function arg(name, fallback) {
  const index = process.argv.indexOf(name);
  return index >= 0 && process.argv[index + 1] ? process.argv[index + 1] : fallback;
}

const port = Number(arg('--port', '0'));
const apiKey = arg('--api-key', '');
const reply = process.env.FAKE_LLM_CONTENT ||
  '{"titles":["One","Two","Three"],"description":"A description","tags":["a"],"hashtags":["#a"],"hook":"Hook","chapters":[]}';

let requests = 0;

const server = http.createServer((req, res) => {
  if (apiKey && req.headers.authorization !== `Bearer ${apiKey}`) {
    res.writeHead(401, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'unauthorized' }));
    return;
  }
  if (req.url === '/health') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ status: 'ok' }));
    return;
  }
  if (req.url === '/v1/chat/completions' && req.method === 'POST') {
    let body = '';
    req.on('data', chunk => { body += chunk; });
    req.on('end', () => {
      requests += 1;
      const parsed = body ? JSON.parse(body) : {};
      const content = process.env.FAKE_LLM_ECHO ? `request-${requests}` : reply;
      if (parsed.stream) {
        res.writeHead(200, {
          'Content-Type': 'text/event-stream',
          'Cache-Control': 'no-cache',
          Connection: 'keep-alive'
        });
        const pieces = content.match(/.{1,12}/gs) || [content];
        let index = 0;
        const timer = setInterval(() => {
          if (index >= pieces.length) {
            clearInterval(timer);
            res.write('data: [DONE]\n\n');
            res.end();
            return;
          }
          res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: pieces[index] } }] })}\n\n`);
          index += 1;
        }, 5);
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        choices: [{ message: { content }, finish_reason: 'stop' }]
      }));
    });
    return;
  }
  res.writeHead(404);
  res.end();
});

server.listen(port, '127.0.0.1');
