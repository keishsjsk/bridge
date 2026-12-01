// node:sqlite (imported by server.js) needs Node 22.13+; check before loading it.
const [major, minor] = process.versions.node.split('.').map(Number);
if (major < 22 || (major === 22 && minor < 13)) {
  console.error(`Нужен Node.js 22.13 или новее, у вас ${process.versions.node}. Скачайте LTS-версию на https://nodejs.org`);
  process.exit(1);
}
(await import('./server.js')).main();
