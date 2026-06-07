// server.js v4 — Render-ready Express + Socket.io
'use strict';
require('dotenv').config();
const express    = require('express');
const http       = require('http');
const { Server } = require('socket.io');
const path       = require('path');
const db         = require('./db');
const bot        = require('./derivBot');
const ml         = require('./ml');
const cfg        = require('./config');

const app    = express();
const server = http.createServer(app);
const io     = new Server(server, { cors:{origin:'*'}, pingTimeout:60000, pingInterval:25000, transports:['websocket','polling'] });

app.use(express.json());
app.use(express.static(path.join(__dirname,'public')));

app.get('/health',       (_, r) => r.json({ status:'ok', ts:Date.now() }));
app.get('/api/trades',   (_, r) => r.json(db.getRecentTrades(50)));
app.get('/api/stats',    (_, r) => r.json(db.getDailyStats()));
app.get('/api/risk',     (_, r) => r.json(bot.getRiskStats()));
app.get('/api/equity',   (_, r) => r.json(db.getEquityCurve()));
app.get('/api/ml/:sym',  (req, r) => r.json(ml.getStats(req.params.sym)));
app.get('/api/monitor',  (_, r) => r.json(bot.getMonitorStats()));
app.get('/api/status',   (_, r) => r.json({ connected:bot.isConnected(), authorized:bot.isAuthorized(), trading:bot.isTrading(), mode:process.env.TRADING_MODE||'demo', symbols:cfg.symbols }));

bot.setEmitter((event, data) => io.emit(event, data));

io.on('connection', socket => {
  console.log(`[dashboard] ${socket.id}`);
  socket.emit('botStatus',    { connected:bot.isConnected(), authorized:bot.isAuthorized(), trading:bot.isTrading(), mode:process.env.TRADING_MODE||'demo' });
  socket.emit('riskStats',    bot.getRiskStats());
  socket.emit('monitorStats', bot.getMonitorStats());
  socket.emit('recentTrades', db.getRecentTrades(30));
  socket.emit('dailyStats',   db.getDailyStats());
  socket.emit('equityCurve',  db.getEquityCurve());
  for (const sym of cfg.symbols) socket.emit('mlStats', { sym, ...ml.getStats(sym) });

  socket.on('cmd:start',  () => { if (!bot.isAuthorized()) { socket.emit('log',{level:'warn',msg:'Not authorized yet',ts:new Date().toISOString()}); return; } bot.startTrading(); io.emit('riskStats', bot.getRiskStats()); });
  socket.on('cmd:stop',   () => { bot.stopTrading(); io.emit('riskStats', bot.getRiskStats()); });
  socket.on('cmd:trades', () => socket.emit('recentTrades', db.getRecentTrades(50)));
  socket.on('disconnect', () => console.log(`[dashboard] disconnected ${socket.id}`));
});

const PORT = parseInt(process.env.PORT || '3000', 10);
server.listen(PORT, '0.0.0.0', () => {
  console.log(`\n╔═════════════════════════════════════════╗`);
  console.log(`║  D3RIV-DIG1T v4  · ML Edition           ║`);
  console.log(`║  http://localhost:${PORT}                   ║`);
  console.log(`║  Mode: ${(process.env.TRADING_MODE||'demo').padEnd(33)}║`);
  console.log(`╚═════════════════════════════════════════╝\n`);
  bot.connect();
});
