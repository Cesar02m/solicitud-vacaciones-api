require('dotenv').config();

const express = require('express');
const helmet = require('helmet');
const cors = require('cors');
const pool = require('./db');

const app = express();

app.use(helmet());
app.use(cors());
app.use(express.json());
app.use('/api/auth', require('./routes/auth'));
app.use('/api/vacaciones', require('./routes/vacaciones'));

app.get('/', (req, res) => {
  res.json({ mensaje: 'API de solicitudes de vacaciones funcionando.' });
});

app.get('/health', async (req, res) => {
  try {
    await pool.query('SELECT NOW()');
    res.json({ api: 'ok', postgres: 'conectado' });
  } catch (error) {
    console.error('Error de PostgreSQL:', error.message);
    res.status(503).json({ api: 'ok', postgres: 'desconectado' });
  }
});

const PORT = process.env.PORT || 3000;

app.listen(PORT, () => {
  console.log(`API ejecutándose en el puerto ${PORT}`);
});
