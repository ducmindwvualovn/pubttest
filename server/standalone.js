const path = require('path');
const { createIngestServer } = require('./ingestServer');

const PORT = Number(process.env.INGEST_PORT) || 8765;

createIngestServer({
  port: PORT,
  staticDir: path.join(__dirname, '..', 'renderer')
})
  .then(() => {
    console.log(`[Standalone Mode] Dashboard UI: http://localhost:${PORT}`);
    console.log(`[Standalone Mode] WebSocket Ingest: ws://0.0.0.0:${PORT}`);
    console.log(`[Standalone Mode] HTTP POST Ingest: http://0.0.0.0:${PORT}/frame | /status | /log`);
  })
  .catch((err) => {
    console.error('Failed to start standalone server:', err);
    process.exit(1);
  });
