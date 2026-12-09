const jwt = require('jsonwebtoken');

function verificarToken(req, res, next) {
  const encabezado = req.headers.authorization;

  if (!encabezado || !encabezado.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'Debes iniciar sesión.' });
  }

  const token = encabezado.split(' ')[1];

  try {
    req.usuario = jwt.verify(token, process.env.JWT_SECRET);
    next();
  } catch (error) {
    return res.status(401).json({ error: 'Sesión inválida o expirada.' });
  }
}

function soloProfesor(req, res, next) {
  if (req.usuario.rol !== 'profesor') {
    return res.status(403).json({ error: 'No tienes permisos de profesor.' });
  }

  next();
}

module.exports = { verificarToken, soloProfesor };
