// node:sqlite (imported by server.js) needs Node 22.13+.
const tooOld = () => {
  console.error(`Нужен Node.js 22.13 или новее, у вас ${process.versions.node}. Скачайте LTS-версию на https://nodejs.org`);
  process.exit(1);
};
const [major, minor] = process.versions.node.split('.').map(Number);
if (major < 22 || (major === 22 && minor < 13)) tooOld();
let server;
try { server = await import('./server.js'); } catch (e) {
  if (/sqlite/.test(e.message) || e.code === 'ERR_UNKNOWN_BUILTIN_MODULE') tooOld();
  throw e;
}
server.main();
