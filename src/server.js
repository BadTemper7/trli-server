import 'dotenv/config'
import http from 'http'
import app from './app.js'
import { connectDB } from './config/db.js'
import { initSocket } from './socket/index.js'
import {drainEmailOutbox} from './services/transactionalMail.js'
import {runGateInAutoCancellation} from './services/gateInAutoCancellationService.js'

const PORT = Number(process.env.PORT || 5000)

function validateEnvironment() {
  const required = ['JWT_SECRET', 'CLIENT_URL', 'ADMIN_URL', 'MONGODB_URI']
  const missing = required.filter((key) => !process.env[key])

  if (missing.length) {
    throw new Error(`Missing required environment variables: ${missing.join(', ')}`)
  }
}

function startServer() {
  validateEnvironment()

  return connectDB()
    .then(() => {
      const server = http.createServer(app)
      initSocket(server)

      server.listen(PORT, () => {
        console.log(`Trans Roadway API listening on port ${PORT}`)
      })

      const mailTimer = setInterval(() => drainEmailOutbox().catch(error => console.error('SMTP outbox retry:',error)), 30000)
      mailTimer.unref()
      // Independent of browser sessions: unpaid approved bookings expire after
      // their scheduled Gate-in time. Every update is rechecked in MongoDB.
      if (process.env.GATE_IN_AUTO_CANCEL_ENABLED === 'true') {
        const runDeadlineSweep = () => runGateInAutoCancellation().catch(error =>
          console.error('[GATE_IN_AUTO_CANCEL_FAILED]', { message: error.message }));
        runDeadlineSweep();
        const deadlineTimer = setInterval(runDeadlineSweep, 15000);
        deadlineTimer.unref();
      } else {
        console.warn('[GATE_IN_AUTO_CANCEL_DISABLED] Review overdue bookings with npm run audit:gate-in-deadlines, then set GATE_IN_AUTO_CANCEL_ENABLED=true.');
      }
      drainEmailOutbox().catch(error => console.error('SMTP outbox:',error))
      server.on('error', (error) => {
        console.error('HTTP server error:', error)
      })

      return server
    })
    .catch((error) => {
      console.error('Failed to start Trans Roadway API:', error)
      process.exitCode = 1
      throw error
    })
}

startServer()

export { app, startServer }
