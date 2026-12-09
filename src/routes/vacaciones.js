
const express = require('express');
const pool = require('../db');
const { verificarToken, soloProfesor } = require('../middleware/auth');
const verificarN8n = require('../middleware/n8nAuth');

const router = express.Router();
// N8N: consultar días disponibles de un alumno
router.get('/n8n/dias/:email', verificarN8n, async (req, res) => {
  try {
    const email = req.params.email.trim().toLowerCase();

    const resultado = await pool.query(
      `SELECT vacation_days, sick_days
       FROM dias_libres
       WHERE email = $1`,
      [email]
    );

    if (resultado.rows.length === 0) {
      return res.status(404).json({
        error: 'No se encontró el registro de días disponibles.'
      });
    }

    res.json(resultado.rows[0]);
  } catch (error) {
    console.error('Error consultando días para n8n:', error.message);
    res.status(500).json({
      error: 'No se pudieron consultar los días disponibles.'
    });
  }
});

// ALUMNO: consultar sus días disponibles
router.get('/mis-dias', verificarToken, async (req, res) => {
  try {
    const resultado = await pool.query(
      `SELECT vacation_days, sick_days
       FROM dias_libres
       WHERE email = $1`,
      [req.usuario.email]
    );

    if (resultado.rows.length === 0) {
      return res.status(404).json({ error: 'No hay registro de días disponibles.' });
    }

    res.json(resultado.rows[0]);
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'No se pudieron consultar los días.' });
  }
});

// ALUMNO: crear solicitud
router.post('/solicitar', verificarToken, async (req, res) => {
  const { fecha_inicio, fecha_fin, comentarios } = req.body;

  if (!fecha_inicio || !fecha_fin) {
    return res.status(400).json({ error: 'Debes indicar ambas fechas.' });
  }

  const inicio = new Date(`${fecha_inicio}T00:00:00Z`);
  const fin = new Date(`${fecha_fin}T00:00:00Z`);

  if (
    Number.isNaN(inicio.getTime()) ||
    Number.isNaN(fin.getTime()) ||
    inicio.toISOString().slice(0, 10) !== fecha_inicio ||
    fin.toISOString().slice(0, 10) !== fecha_fin ||
    fin < inicio
  ) {
    return res.status(400).json({ error: 'Las fechas no son válidas.' });
  }

  const dias = Math.round((fin - inicio) / 86400000) + 1;

  try {
    const resultado = await pool.query(
      `INSERT INTO vacaciones
       (usuario_id, fecha_inicio, fecha_fin, dias_solicitados, comentarios)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING *`,
      [
        req.usuario.id,
        fecha_inicio,
        fecha_fin,
        dias,
        comentarios || null
      ]
    );

    res.status(201).json({
      mensaje: 'Solicitud enviada para revisión.',
      solicitud: resultado.rows[0]
    });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'No se pudo crear la solicitud.' });
  }
});

// ALUMNO: consultar sus solicitudes
router.get('/mis-solicitudes', verificarToken, async (req, res) => {
  try {
    const resultado = await pool.query(
      `SELECT id, fecha_inicio, fecha_fin, dias_solicitados,
              comentarios, estado, motivo_rechazo, creado_en
       FROM vacaciones
       WHERE usuario_id = $1
       ORDER BY creado_en DESC`,
      [req.usuario.id]
    );

    res.json(resultado.rows);
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'No se pudieron consultar las solicitudes.' });
  }
});

// PROFESOR: consultar todas las solicitudes
router.get('/todas', verificarToken, soloProfesor, async (req, res) => {
  try {
    const resultado = await pool.query(
      `SELECT v.*, u.nombre, u.email
       FROM vacaciones v
       JOIN usuarios u ON u.id = v.usuario_id
       ORDER BY v.creado_en DESC`
    );

    res.json(resultado.rows);
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'No se pudieron consultar las solicitudes.' });
  }
});

// PROFESOR: aprobar o rechazar una solicitud
router.patch('/:id/revisar', verificarToken, soloProfesor, async (req, res) => {
  const { estado, motivo } = req.body;
  const solicitudId = Number(req.params.id);

  if (!Number.isInteger(solicitudId) || solicitudId <= 0) {
    return res.status(400).json({ error: 'ID de solicitud no válido.' });
  }

  if (!['aprobada', 'rechazada'].includes(estado)) {
    return res.status(400).json({ error: 'Estado no válido.' });
  }

  if (estado === 'rechazada' && !motivo?.trim()) {
    return res.status(400).json({ error: 'Indica el motivo del rechazo.' });
  }

  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    const consulta = await client.query(
      `SELECT v.*, u.email
       FROM vacaciones v
       JOIN usuarios u ON u.id = v.usuario_id
       WHERE v.id = $1
       FOR UPDATE OF v`,
      [solicitudId]
    );

    if (consulta.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Solicitud no encontrada.' });
    }

    const solicitud = consulta.rows[0];

    if (solicitud.estado !== 'pendiente') {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'Esta solicitud ya fue revisada.' });
    }

    if (estado === 'aprobada') {
      const descuento = await client.query(
        `UPDATE dias_libres
         SET vacation_days = vacation_days - $1
         WHERE email = $2 AND vacation_days >= $1
         RETURNING vacation_days`,
        [solicitud.dias_solicitados, solicitud.email]
      );

      if (descuento.rowCount === 0) {
        await client.query('ROLLBACK');
        return res.status(409).json({
          error: 'El alumno no tiene suficientes días disponibles.'
        });
      }
    }

    const actualizada = await client.query(
      `UPDATE vacaciones
       SET estado = $1,
           motivo_rechazo = $2,
           revisado_por = $3
       WHERE id = $4
       RETURNING *`,
      [
        estado,
        estado === 'rechazada' ? motivo.trim() : null,
        req.usuario.id,
        solicitudId
      ]
    );

    await client.query('COMMIT');

    res.json({
      mensaje: estado === 'aprobada'
        ? 'Solicitud aprobada y días descontados.'
        : 'Solicitud rechazada.',
      solicitud: actualizada.rows[0]
    });
  } catch (error) {
    await client.query('ROLLBACK');
    console.error(error);
    res.status(500).json({ error: 'No se pudo revisar la solicitud.' });
  } finally {
    client.release();
  }
});
// N8N: revisar solicitud de vacaciones desde el formulario de RH
router.post('/n8n/revisar', verificarN8n, async (req, res) => {
  const client = await pool.connect();

  try {
    const { solicitud_id, decision, motivo_rechazo } = req.body;

    if (
      !Number.isInteger(Number(solicitud_id)) ||
      !['Aprobar', 'Rechazar'].includes(decision)
    ) {
      return res.status(400).json({
        error: 'ID de solicitud o decisión inválidos.'
      });
    }

    await client.query('BEGIN');

    const consulta = await client.query(
      `SELECT v.id, v.usuario_id, v.dias_solicitados,
              v.estado, u.email
       FROM vacaciones v
       JOIN usuarios u ON u.id = v.usuario_id
       WHERE v.id = $1
       FOR UPDATE OF v`,
      [solicitud_id]
    );

    if (consulta.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({
        error: 'No se encontró la solicitud.'
      });
    }

    const solicitud = consulta.rows[0];

    if (solicitud.estado !== 'pendiente') {
      await client.query('ROLLBACK');
      return res.status(409).json({
        error: 'Esta solicitud ya fue revisada.'
      });
    }

    if (decision === 'Aprobar') {
      const descuento = await client.query(
        `UPDATE public.dias_libres
         SET vacation_days = vacation_days - $1
         WHERE LOWER(email) = LOWER($2)
           AND vacation_days >= $1
         RETURNING vacation_days`,
        [solicitud.dias_solicitados, solicitud.email]
      );

      if (descuento.rows.length === 0) {
        await client.query('ROLLBACK');
        return res.status(400).json({
          error: 'El alumno no tiene suficientes días disponibles.'
        });
      }

      await client.query(
        `UPDATE vacaciones
         SET estado = 'aprobada',
             motivo_rechazo = NULL
         WHERE id = $1`,
        [solicitud_id]
      );
    } else {
      await client.query(
        `UPDATE vacaciones
         SET estado = 'rechazada',
             motivo_rechazo = $2
         WHERE id = $1`,
        [solicitud_id, motivo_rechazo || 'Sin motivo especificado']
      );
    }

    await client.query('COMMIT');

    res.json({
      mensaje: decision === 'Aprobar'
        ? 'Solicitud aprobada y días descontados.'
        : 'Solicitud rechazada.',
      solicitud_id: Number(solicitud_id),
      estado: decision === 'Aprobar' ? 'aprobada' : 'rechazada'
    });

  } catch (error) {
    await client.query('ROLLBACK');
    console.error('Error revisando solicitud:', error.message);
    res.status(500).json({
      error: 'No se pudo revisar la solicitud.'
    });
  } finally {
    client.release();
  }
});

// N8N: registrar solicitud enviada desde el formulario
router.post('/n8n/solicitar', verificarN8n, async (req, res) => {
  const { email, fecha_inicio, fecha_fin, comentarios } = req.body;

  if (!email || !fecha_inicio || !fecha_fin) {
    return res.status(400).json({
      error: 'Faltan datos para registrar la solicitud.'
    });
  }

  const inicio = new Date(`${fecha_inicio}T00:00:00Z`);
  const fin = new Date(`${fecha_fin}T00:00:00Z`);

  if (
    Number.isNaN(inicio.getTime()) ||
    Number.isNaN(fin.getTime()) ||
    inicio.toISOString().slice(0, 10) !== fecha_inicio ||
    fin.toISOString().slice(0, 10) !== fecha_fin ||
    fin < inicio
  ) {
    return res.status(400).json({ error: 'Las fechas no son válidas.' });
  }

  const dias = Math.round((fin - inicio) / 86400000) + 1;
  const client = await pool.connect();

  try {
    const usuario = await client.query(
      'SELECT id FROM usuarios WHERE LOWER(email) = LOWER($1)',
      [email.trim()]
    );

    if (usuario.rows.length === 0) {
      return res.status(404).json({ error: 'No se encontró un alumno con ese correo.' });
    }

    const resultado = await client.query(
      `INSERT INTO vacaciones
       (usuario_id, fecha_inicio, fecha_fin, dias_solicitados, comentarios)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING *`,
      [
        usuario.rows[0].id,
        fecha_inicio,
        fecha_fin,
        dias,
        comentarios || null
      ]
    );

    return res.status(201).json({
      mensaje: 'Solicitud registrada correctamente.',
      solicitud: resultado.rows[0]
    });
  } catch (error) {
    console.error('Error registrando solicitud desde n8n:', error.message);
    return res.status(500).json({ error: 'No se pudo registrar la solicitud.' });
  } finally {
    client.release();
  }
});

module.exports = router;