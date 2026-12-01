// Camera and microphone only work on https or localhost, so serve the page on localhost.
const http = require('http'), fs = require('fs'), path = require('path');
const PORT = 5173;
http.createServer((req, res) => {
  if (req.url !== '/' && req.url !== '/index.html') { res.writeHead(404); return res.end(); }
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  fs.createReadStream(path.join(__dirname, 'index.html')).pipe(res);
}).listen(PORT, '127.0.0.1', () => console.log(`SignBridge: http://localhost:${PORT}`));
