const express = require('express');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const pool = require('../db');

const router = express.Router();

function generarToken(usuario) {
  return jwt.sign(
    {
      id: usuario.id,
      email: usuario.email,
      rol: usuario.rol
    },
    process.env.JWT_SECRET,
    { expiresIn: '8h' }
  );
}

// REGISTRO DE ALUMNOS
router.post('/registro', async (req, res) => {
  const { nombre, email, password } = req.body;

  if (!nombre || !email || !password) {
    return res.status(400).json({
      error: 'Nombre, correo y contraseña son obligatorios.'
    });
  }

  if (password.length < 8) {
    return res.status(400).json({
      error: 'La contraseña debe tener al menos 8 caracteres.'
    });
  }

  const correo = email.trim().toLowerCase();
  const nombreCompleto = nombre.trim();

  if (!nombreCompleto || nombreCompleto.length > 150) {
    return res.status(400).json({ error: 'Nombre no válido.' });
  }

  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    const hash = await bcrypt.hash(password, 12);

    const resultado = await client.query(
      `INSERT INTO usuarios (nombre, email, password_hash, rol)
       VALUES ($1, $2, $3, 'alumno')
       RETURNING id, nombre, email, rol`,
      [nombreCompleto, correo, hash]
    );

    await client.query(
      `INSERT INTO dias_libres (email, vacation_days, sick_days)
       VALUES ($1, 0, 0)
       ON CONFLICT (email) DO NOTHING`,
      [correo]
    );

    await client.query('COMMIT');

    const usuario = resultado.rows[0];
    const token = generarToken(usuario);

    res.status(201).json({
      mensaje: 'Cuenta creada correctamente.',
      usuario,
      token
    });
  } catch (error) {
    await client.query('ROLLBACK');

    if (error.code === '23505') {
      return res.status(409).json({
        error: 'Este correo ya está registrado.'
      });
    }

    console.error('Error en registro:', error.message);
    res.status(500).json({ error: 'No se pudo crear la cuenta.' });
  } finally {
    client.release();
  }
});

// INICIO DE SESIÓN
router.post('/login', async (req, res) => {
  const { email, password } = req.body;

  if (!email || !password) {
    return res.status(400).json({
      error: 'Correo y contraseña son obligatorios.'
    });
  }

  try {
    const resultado = await pool.query(
      `SELECT id, nombre, email, password_hash, rol
       FROM usuarios
       WHERE email = $1`,
      [email.trim().toLowerCase()]
    );

    if (resultado.rows.length === 0) {
      return res.status(401).json({
        error: 'Correo o contraseña incorrectos.'
      });
    }

    const usuario = resultado.rows[0];
    const coincide = await bcrypt.compare(
      password,
      usuario.password_hash
    );

    if (!coincide) {
      return res.status(401).json({
        error: 'Correo o contraseña incorrectos.'
      });
    }

    const datosUsuario = {
      id: usuario.id,
      nombre: usuario.nombre,
      email: usuario.email,
      rol: usuario.rol
    };

    res.json({
      mensaje: 'Inicio de sesión correcto.',
      usuario: datosUsuario,
      token: generarToken(datosUsuario)
    });
  } catch (error) {
    console.error('Error en login:', error.message);
    res.status(500).json({ error: 'No se pudo iniciar sesión.' });
  }
});

module.exports = router;
