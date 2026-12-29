const app = require('./app');
const { connectDatabase } = require('./config/database');
const env = require('./config/env');
const mongoose = require('mongoose');

async function bootstrap() {
  await connectDatabase();
  const host = env.nodeEnv === 'development' && process.env.VELISSE_LOCAL_MEDIA === '1' ? '127.0.0.1' : undefined;
  const server = app.listen(env.port, host, () => {
    console.log(`Invitaciones API listening on http://localhost:${env.port}/api`);
  });
  let stopping = false;
  async function shutdown(signal) {
    if (stopping) return;
    stopping = true;
    console.log('Graceful shutdown:', signal);
    const timer = setTimeout(() => {
      server.closeAllConnections();
      process.exit(1);
    }, 30000).unref();
    try {
      await new Promise(resolve => { server.close(resolve); server.closeIdleConnections(); });
      await mongoose.disconnect();
      clearTimeout(timer);
    } catch (error) {
      console.error('Shutdown failed:', error.message);
      process.exitCode = 1;
    }
  }
  process.once('SIGTERM', () => shutdown('SIGTERM'));
  process.once('SIGINT', () => shutdown('SIGINT'));
}

bootstrap().catch((error) => {
  console.error('API failed to start', error);
  process.exit(1);
});
