/* seguridad.js — Contraseña del administrador.

   Cómo funciona (y hasta dónde protege):
   - La contraseña nunca se guarda: solo una huella (PBKDF2-SHA256, con sal aleatoria, 150 000 vueltas).
   - Al crearla se genera un CÓDIGO DE RECUPERACIÓN que se muestra una sola vez; también se guarda solo su huella.
     Es la única forma de entrar si se olvida la contraseña: no hay servidor ni correo.
   - Tras 5 intentos fallidos hay que esperar (30 s, 1 min, 2 min… hasta 10 min).
   - Es una barrera contra curiosos y contra quien tome la tablet un momento. NO es una caja fuerte:
     quien tenga conocimientos técnicos y acceso prolongado al dispositivo puede saltársela.
   - La contraseña es de ESTE dispositivo: no va en las copias de seguridad ni las copias la cambian. */

const Seg = (() => {
  const ITER = 150000;
  const ALFABETO = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // 32 letras/números sin confusiones (sin 0, O, 1, I)
  const MIN = 6;
  const INTENTOS = 5;
  const enc = new TextEncoder();

  const aB64 = u8 => btoa(String.fromCharCode(...u8));
  const deB64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
  const disponible = () => !!(typeof crypto !== 'undefined' && crypto.subtle && crypto.getRandomValues);
  const normCodigo = t => String(t == null ? '' : t).toUpperCase().replace(/[^A-Z0-9]/g, '');

  async function derivar(texto, salt, iter) {
    const llave = await crypto.subtle.importKey('raw', enc.encode(texto), 'PBKDF2', false, ['deriveBits']);
    const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: iter }, llave, 256);
    return aB64(new Uint8Array(bits));
  }
  function iguales(a, b) {
    if (a.length !== b.length) return false;
    let r = 0;
    for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
    return r === 0;
  }
  async function crearHuella(texto) {
    const salt = crypto.getRandomValues(new Uint8Array(16));
    return { salt: aB64(salt), hash: await derivar(texto, salt, ITER), iter: ITER };
  }
  const comprobar = async (texto, reg) => iguales(await derivar(texto, deB64(reg.salt), reg.iter), reg.hash);

  function nuevoCodigo() {
    const b = crypto.getRandomValues(new Uint8Array(16));
    return [...b].map(x => ALFABETO[x & 31]).join('').match(/.{4}/g).join('-');
  }
  function validarClave(p) {
    if (typeof p !== 'string' || p.length < MIN) throw new Error(`La contraseña debe tener al menos ${MIN} caracteres.`);
  }

  const cargar = () => DB.leerConfig('seguridad', null);
  const configurada = async () => !!(await cargar());

  /* Anota un intento fallido y calcula la espera. */
  async function falloIntento(s) {
    s.fallos = (s.fallos || 0) + 1;
    let espera = 0;
    if (s.fallos >= INTENTOS) {
      espera = Math.min(30 * 2 ** (s.fallos - INTENTOS), 600);
      s.bloqueadoHasta = Date.now() + espera * 1000;
    }
    await DB.guardarConfig('seguridad', s);
    return { ok: false, restan: Math.max(0, INTENTOS - s.fallos), espera };
  }
  async function exitoIntento(s) {
    if (s.fallos || s.bloqueadoHasta) {
      s.fallos = 0;
      s.bloqueadoHasta = 0;
      await DB.guardarConfig('seguridad', s);
    }
    return { ok: true };
  }
  const enEspera = s => (s.bloqueadoHasta > Date.now()
    ? { ok: false, restan: 0, espera: Math.ceil((s.bloqueadoHasta - Date.now()) / 1000) }
    : null);

  /* Primera configuración. Devuelve el código de recuperación (hay que mostrarlo UNA vez). */
  async function crear(clave) {
    if (!disponible()) throw new Error('Esta conexión no permite proteger con contraseña. Abre la app desde su dirección https.');
    validarClave(clave);
    if (await cargar()) throw new Error('Ya hay una contraseña configurada.');
    const codigo = nuevoCodigo();
    await DB.guardarConfig('seguridad', {
      clave: await crearHuella(clave),
      recup: await crearHuella(normCodigo(codigo)),
      fallos: 0,
      bloqueadoHasta: 0
    });
    await DB.anotar('seguridad', 'Contraseña de administrador creada');
    return codigo;
  }

  async function verificar(clave) {
    const s = await cargar();
    if (!s) return { ok: true };
    const espera = enEspera(s);
    if (espera) return espera;
    return (await comprobar(clave, s.clave)) ? exitoIntento(s) : falloIntento(s);
  }

  /* Cambiar la contraseña exige la actual. */
  async function cambiar(actual, nueva) {
    const r = await verificar(actual);
    if (!r.ok) return r;
    validarClave(nueva);
    const s = await cargar();
    s.clave = await crearHuella(nueva);
    await DB.guardarConfig('seguridad', s);
    await DB.anotar('seguridad', 'Contraseña de administrador cambiada');
    return { ok: true };
  }

  /* Olvidé la contraseña: entra con el código de recuperación y pone una nueva.
     Devuelve { ok: true, codigo } con un código de recuperación NUEVO (el anterior deja de valer). */
  async function recuperar(codigo, nueva) {
    const s = await cargar();
    if (!s) throw new Error('No hay contraseña configurada.');
    const espera = enEspera(s);
    if (espera) return espera;
    if (!(await comprobar(normCodigo(codigo), s.recup))) return falloIntento(s);
    validarClave(nueva);
    const nuevoRec = nuevoCodigo();
    s.clave = await crearHuella(nueva);
    s.recup = await crearHuella(normCodigo(nuevoRec));
    s.fallos = 0;
    s.bloqueadoHasta = 0;
    await DB.guardarConfig('seguridad', s);
    await DB.anotar('seguridad', 'Contraseña restablecida con el código de recuperación');
    return { ok: true, codigo: nuevoRec };
  }

  /* Genera otro código de recuperación (exige la contraseña actual). */
  async function nuevoCodigoRecuperacion(actual) {
    const r = await verificar(actual);
    if (!r.ok) return r;
    const s = await cargar();
    const codigo = nuevoCodigo();
    s.recup = await crearHuella(normCodigo(codigo));
    await DB.guardarConfig('seguridad', s);
    await DB.anotar('seguridad', 'Código de recuperación nuevo generado');
    return { ok: true, codigo };
  }

  return { disponible, configurada, crear, verificar, cambiar, recuperar, nuevoCodigoRecuperacion, MIN, INTENTOS };
})();
