/* db.js — Base de datos local de la cafetería (app del administrador, IndexedDB).
   Todo se guarda en el propio dispositivo; no necesita internet.

   Conceptos:
   - producto: nombre, categoría, stock mínimo y presentaciones de VENTA (Unidad, Caja, Lote) con su precio.
   - lote: cada entrada de almacén con su costo. Guarda cuántas unidades quedan en almacén
     y cuántas se enviaron a cafetería. Al enviar se toma del lote más viejo primero (FIFO).
   - pendientes: cambios que los dependientes todavía no tienen (precios, envíos, cambios de nombre).
   - movimientos: registro de todo lo que pasa (entradas, salidas, precios, ajustes, correcciones).
     La app solo AÑADE movimientos; no hay ninguna pantalla para editarlos o borrarlos.
   - dependientes: nombre y código de cada uno. Al eliminar uno NO se borra su registro: queda marcado
     como eliminado, para que sus ventas y cierres futuros sigan teniendo dueño.
   - Todo el dinero se guarda en centavos (enteros) para evitar errores de decimales.
*/

const DB = (() => {
  const NOMBRE = 'cafeteria';
  const VERSION = 3; // v2 añadió "movimientos" y v3 añade "dependientes"; los datos anteriores se conservan
  const TIPOS = ['Unidad', 'Caja', 'Lote'];
  const MOTIVOS = ['Conteo físico', 'Rotura', 'Merma', 'Pérdida o robo', 'Vencido', 'Error de registro', 'Otro'];
  const ALMACENES = ['productos', 'lotes', 'pendientes', 'config', 'movimientos', 'dependientes'];
  const OBLIGATORIOS = ['productos', 'lotes', 'pendientes', 'config', 'movimientos']; // 'dependientes' es opcional en copias antiguas
  let _db = null;
  let _orden = 0;

  function abrir() {
    if (_db) return Promise.resolve(_db);
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(NOMBRE, VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains('productos')) db.createObjectStore('productos', { keyPath: 'id' });
        if (!db.objectStoreNames.contains('lotes')) {
          const lotes = db.createObjectStore('lotes', { keyPath: 'id' });
          lotes.createIndex('porProducto', 'productoId');
        }
        if (!db.objectStoreNames.contains('pendientes')) db.createObjectStore('pendientes', { keyPath: 'id' });
        if (!db.objectStoreNames.contains('config')) db.createObjectStore('config', { keyPath: 'clave' });
        if (!db.objectStoreNames.contains('movimientos')) db.createObjectStore('movimientos', { keyPath: 'id' });
        if (!db.objectStoreNames.contains('dependientes')) db.createObjectStore('dependientes', { keyPath: 'id' });
      };
      req.onblocked = () => reject(new Error('Hay otra ventana de la app abierta. Ciérrala y vuelve a abrir.'));
      req.onsuccess = () => {
        _db = req.result;
        _db.onversionchange = () => { _db.close(); _db = null; };
        resolve(_db);
      };
      req.onerror = () => reject(req.error);
    });
  }

  const pedir = req => new Promise((ok, mal) => {
    req.onsuccess = () => ok(req.result);
    req.onerror = () => mal(req.error);
  });

  const terminar = tx => new Promise((ok, mal) => {
    tx.oncomplete = () => ok();
    tx.onerror = () => mal(tx.error);
    tx.onabort = () => mal(tx.error || new Error('Operación cancelada'));
  });

  const nuevoId = () => (typeof crypto !== 'undefined' && crypto.randomUUID)
    ? crypto.randomUUID()
    : Date.now().toString(36) + Math.random().toString(36).slice(2, 10);

  const din = c => (c / 100).toFixed(2);
  const dinU = c => { const s = (c / 100).toFixed(3); return s.endsWith('0') ? s.slice(0, -1) : s; };
  const limpiar = t => String(t == null ? '' : t).trim().replace(/\s+/g, ' ');
  const normN = t => limpiar(t).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  const presDe = (p, tipo) => p.presentaciones.find(x => x.nombre === tipo);
  const fechaCorta = t => new Date(t).toLocaleDateString('es');
  const costoU = l => l.costoTotal / l.unidades;

  /* Anota un movimiento dentro de la transacción que se está haciendo. */
  function registrar(tx, tipo, p, texto, extra) {
    tx.objectStore('movimientos').put({
      id: nuevoId(), fecha: Date.now(), orden: ++_orden, tipo,
      productoId: p ? p.id : null, producto: p ? p.nombre : null, texto, ...(extra || {})
    });
  }

  async function todos(nombre) {
    const db = await abrir();
    return pedir(db.transaction(nombre).objectStore(nombre).getAll());
  }
  const listarProductos = () => todos('productos');
  const listarLotes = () => todos('lotes');
  const listarPendientes = () => todos('pendientes');
  async function listarMovimientos() {
    const m = await todos('movimientos');
    return m.sort((a, b) => b.fecha - a.fecha || (b.orden || 0) - (a.orden || 0));
  }

  async function leerConfig(clave, porDefecto) {
    const db = await abrir();
    const r = await pedir(db.transaction('config').objectStore('config').get(clave));
    return r ? r.valor : porDefecto;
  }

  async function guardarConfig(clave, valor) {
    const db = await abrir();
    const tx = db.transaction(['config'], 'readwrite');
    const fin = terminar(tx);
    tx.objectStore('config').put({ clave, valor });
    await fin;
  }

  /* Anota un movimiento suelto en el registro (por ejemplo, cambios de seguridad). */
  async function anotar(tipo, texto) {
    const db = await abrir();
    const tx = db.transaction(['movimientos'], 'readwrite');
    const fin = terminar(tx);
    registrar(tx, tipo, null, texto);
    await fin;
  }

  async function subirVersion(cfg) {
    const reg = await pedir(cfg.get('versionCatalogo'));
    cfg.put({ clave: 'versionCatalogo', valor: (reg ? reg.valor : 0) + 1 });
  }

  function validarCantidadYUnidades(tipo, cantidad, por) {
    if (!TIPOS.includes(tipo)) throw new Error('Tipo no válido.');
    if (!Number.isInteger(cantidad) || cantidad < 1) throw new Error('La cantidad debe ser un número entero mayor que 0.');
    if (!Number.isInteger(por) || por < 1 || (tipo !== 'Unidad' && por < 2)) {
      throw new Error(`Las unidades por ${tipo.toLowerCase()} deben ser un número entero de 2 o más.`);
    }
  }

  /* ENTRADA AL ALMACÉN.
     Si el producto no existe (se compara el nombre sin mayúsculas ni tildes) se crea aquí.
     Crea un lote con su costo total; el costo por unidad es costoTotal / unidades.
     stockMinimo (opcional): cantidad de unidades en almacén a partir de la cual se avisa. */
  async function registrarEntrada({ nombre, categoria, tipo, unidadesPor, cantidad, precioCompra, stockMinimo }) {
    const n = limpiar(nombre);
    if (!n) throw new Error('Falta el nombre del producto.');
    const por = tipo === 'Unidad' ? 1 : unidadesPor;
    validarCantidadYUnidades(tipo, cantidad, por);
    if (!Number.isInteger(precioCompra) || precioCompra < 1) throw new Error('Falta el precio de compra.');
    if (stockMinimo != null && (!Number.isInteger(stockMinimo) || stockMinimo < 0)) throw new Error('El stock mínimo debe ser un número entero (0 o más).');

    const db = await abrir();
    const tx = db.transaction(['productos', 'lotes', 'movimientos'], 'readwrite');
    const fin = terminar(tx);
    fin.catch(() => {});
    const prods = tx.objectStore('productos');

    const existentes = await pedir(prods.getAll());
    let p = existentes.find(x => normN(x.nombre) === normN(n));
    const nuevo = !p;
    if (!p) {
      p = {
        id: nuevoId(),
        nombre: n,
        categoria: categoria || 'Otros',
        tipo: 'normal', // reservado: más adelante 'receta' (pizza, café)
        activo: true,
        creado: Date.now(),
        stockMinimo: 0,
        presentaciones: [{ nombre: 'Unidad', unidades: 1, precioVenta: null }]
      };
    } else if (p.activo === false) {
      p.activo = true;
    }
    let notaMinimo = '';
    if (stockMinimo != null && stockMinimo !== (p.stockMinimo || 0)) {
      p.stockMinimo = stockMinimo;
      notaMinimo = stockMinimo > 0 ? ` · aviso de stock mínimo: ${stockMinimo} u` : ' · aviso de stock mínimo quitado';
    }
    if (tipo !== 'Unidad') {
      const pr = presDe(p, tipo);
      if (!pr) p.presentaciones.push({ nombre: tipo, unidades: por, precioVenta: null });
      else if (pr.precioVenta == null) pr.unidades = por;
    }
    prods.put(p);

    const unidades = cantidad * por;
    const lote = {
      id: nuevoId(),
      productoId: p.id,
      fecha: Date.now(),
      presentacion: tipo,
      cantidad,
      unidadesPor: por,
      unidades,
      almacen: unidades,
      cafeteria: 0,
      costoTotal: Math.round(cantidad * precioCompra)
    };
    tx.objectStore('lotes').put(lote);
    registrar(tx, 'entrada', p,
      `Entrada${nuevo ? ' (producto nuevo)' : ''}: ${cantidad} × ${tipo}${por > 1 ? ` de ${por} u` : ''} de ${p.nombre} · ${unidades} u · costo por unidad ${dinU(costoU(lote))} (total ${din(lote.costoTotal)})${notaMinimo}`);
    await fin;
    return { producto: p, lote, nuevo };
  }

  /* SALIDA A CAFETERÍA.
     Se envía por Unidad, Caja o Lote y se fija el precio de venta de esa presentación.
     Las unidades se toman del lote más viejo primero (FIFO).
     Si el precio (o las unidades por caja/lote) cambia, sube la versión y queda pendiente. */
  async function enviarACafeteria({ productoId, tipo, unidadesPor, cantidad, precioVenta }) {
    const por = tipo === 'Unidad' ? 1 : unidadesPor;
    validarCantidadYUnidades(tipo, cantidad, por);
    if (!Number.isInteger(precioVenta) || precioVenta < 1) throw new Error('Falta el precio de venta.');
    const unidades = cantidad * por;

    const db = await abrir();
    const tx = db.transaction(['productos', 'lotes', 'pendientes', 'config', 'movimientos'], 'readwrite');
    const fin = terminar(tx);
    fin.catch(() => {});
    const prods = tx.objectStore('productos');
    const lotes = tx.objectStore('lotes');
    const pend = tx.objectStore('pendientes');
    const cfg = tx.objectStore('config');

    const p = await pedir(prods.get(productoId));
    if (!p) { tx.abort(); throw new Error('No se encontró el producto.'); }

    const delProducto = await pedir(lotes.index('porProducto').getAll(productoId));
    delProducto.sort((a, b) => a.fecha - b.fecha);
    const disponible = delProducto.reduce((s, l) => s + l.almacen, 0);
    if (disponible < unidades) {
      tx.abort();
      throw new Error(`En almacén solo hay ${disponible} unidades de ${p.nombre}.`);
    }

    let faltan = unidades;
    let costo = 0;
    for (const l of delProducto) {
      if (faltan <= 0) break;
      const toma = Math.min(l.almacen, faltan);
      if (toma > 0) {
        l.almacen -= toma;
        l.cafeteria += toma;
        faltan -= toma;
        costo += toma * costoU(l);
        lotes.put(l);
      }
    }

    let pr = presDe(p, tipo);
    if (!pr) { pr = { nombre: tipo, unidades: por, precioVenta: null }; p.presentaciones.push(pr); }
    const antesPrecio = pr.precioVenta;
    const antesUnidades = pr.unidades;
    if (antesPrecio !== precioVenta || antesUnidades !== por) {
      pr.precioVenta = precioVenta;
      pr.unidades = por;
      prods.put(p);
      await subirVersion(cfg);
      const etiqueta = `${tipo}${por > 1 ? ` (${por} u)` : ''}`;
      let texto;
      if (antesPrecio == null) {
        texto = `Precio nuevo — ${p.nombre}: ${etiqueta} ${din(precioVenta)}`;
      } else {
        texto = `Precio cambiado — ${p.nombre}: ${etiqueta} ${antesPrecio !== precioVenta ? `${din(antesPrecio)} → ${din(precioVenta)}` : din(precioVenta)}`;
        if (antesUnidades !== por) texto += ` (antes ${antesUnidades} u por ${tipo.toLowerCase()})`;
      }
      pend.put({ id: nuevoId(), tipo: 'precio', texto, fecha: Date.now() });
      registrar(tx, 'precio', p, texto);
    }

    const textoEnvio = `${cantidad} × ${tipo}${por > 1 ? ` de ${por} u` : ''} de ${p.nombre} (${unidades} u)`;
    pend.put({ id: nuevoId(), tipo: 'envio', texto: `Enviado a cafetería: ${textoEnvio}`, fecha: Date.now() });
    registrar(tx, 'salida', p, `Salida a cafetería: ${textoEnvio} · precio ${din(precioVenta)} por ${tipo.toLowerCase()} · costo ${din(Math.round(costo))}`);
    await fin;
  }

  /* Cambia nombre, categoría, stock mínimo o archiva/reactiva un producto. */
  async function editarProducto(id, cambios) {
    if (cambios.stockMinimo !== undefined && (!Number.isInteger(cambios.stockMinimo) || cambios.stockMinimo < 0)) {
      throw new Error('El stock mínimo debe ser un número entero (0 o más).');
    }
    const db = await abrir();
    const tx = db.transaction(['productos', 'pendientes', 'config', 'movimientos'], 'readwrite');
    const fin = terminar(tx);
    fin.catch(() => {});
    const prods = tx.objectStore('productos');
    const pend = tx.objectStore('pendientes');
    const cfg = tx.objectStore('config');

    const p = await pedir(prods.get(id));
    if (!p) { tx.abort(); throw new Error('No se encontró el producto.'); }
    const nuevo = { ...p };

    if (cambios.nombre !== undefined) {
      const n = limpiar(cambios.nombre);
      if (!n) { tx.abort(); throw new Error('Falta el nombre del producto.'); }
      const otros = await pedir(prods.getAll());
      if (otros.some(x => x.id !== id && x.activo !== false && normN(x.nombre) === normN(n))) {
        tx.abort();
        throw new Error('Ya existe un producto con ese nombre.');
      }
      nuevo.nombre = n;
    }
    if (cambios.categoria !== undefined) nuevo.categoria = cambios.categoria;
    if (cambios.activo !== undefined) nuevo.activo = cambios.activo;
    if (cambios.stockMinimo !== undefined) nuevo.stockMinimo = cambios.stockMinimo;

    const avisos = [];
    if (nuevo.nombre !== p.nombre || nuevo.categoria !== p.categoria) {
      avisos.push(['producto_editado', `Producto editado: ${p.nombre}${nuevo.nombre !== p.nombre ? ' → ' + nuevo.nombre : ''}${nuevo.categoria !== p.categoria ? ` (categoría: ${nuevo.categoria})` : ''}`]);
    }
    if (p.activo !== false && nuevo.activo === false) avisos.push(['producto_archivado', `Producto archivado: ${nuevo.nombre}`]);
    if (p.activo === false && nuevo.activo !== false) avisos.push(['producto_reactivado', `Producto reactivado: ${nuevo.nombre}`]);

    prods.put(nuevo);
    if (avisos.length) {
      await subirVersion(cfg);
      for (const [tipo, texto] of avisos) {
        pend.put({ id: nuevoId(), tipo, texto, fecha: Date.now() });
        registrar(tx, 'edicion', nuevo, texto);
      }
    }
    if ((nuevo.stockMinimo || 0) !== (p.stockMinimo || 0)) {
      registrar(tx, 'edicion', nuevo, `Stock mínimo de ${nuevo.nombre}: ${p.stockMinimo || 0} → ${nuevo.stockMinimo || 0} u`);
    }
    await fin;
    return nuevo;
  }

  /* AJUSTE DE INVENTARIO (solo almacén).
     "real" es lo que se contó de verdad. Si falta, se descuenta de los lotes más viejos;
     si sobra, se crea un lote de ajuste valorado al costo del último lote. Siempre con motivo. */
  async function ajustarAlmacen({ productoId, real, motivo, nota }) {
    if (!Number.isInteger(real) || real < 0) throw new Error('La cantidad real debe ser un número entero (0 o más).');
    if (!MOTIVOS.includes(motivo)) throw new Error('Elige un motivo.');
    const n = limpiar(nota);
    if (motivo === 'Otro' && !n) throw new Error('Explica el motivo en la nota.');

    const db = await abrir();
    const tx = db.transaction(['productos', 'lotes', 'movimientos'], 'readwrite');
    const fin = terminar(tx);
    fin.catch(() => {});
    const lotes = tx.objectStore('lotes');

    const p = await pedir(tx.objectStore('productos').get(productoId));
    if (!p) { tx.abort(); throw new Error('No se encontró el producto.'); }
    const delProducto = await pedir(lotes.index('porProducto').getAll(productoId));
    delProducto.sort((a, b) => a.fecha - b.fecha);
    const actual = delProducto.reduce((s, l) => s + l.almacen, 0);
    const dif = real - actual;
    if (dif === 0) { tx.abort(); throw new Error('El conteo coincide con el sistema: no hay nada que ajustar.'); }

    let valor = 0;
    if (dif < 0) {
      let faltan = -dif;
      for (const l of delProducto) {
        if (faltan <= 0) break;
        const toma = Math.min(l.almacen, faltan);
        if (toma > 0) { l.almacen -= toma; faltan -= toma; valor += toma * costoU(l); lotes.put(l); }
      }
    } else {
      const ref = [...delProducto].reverse().find(l => l.presentacion !== 'Ajuste');
      const lote = {
        id: nuevoId(), productoId, fecha: Date.now(), presentacion: 'Ajuste', cantidad: dif, unidadesPor: 1,
        unidades: dif, almacen: dif, cafeteria: 0, costoTotal: Math.round(dif * (ref ? costoU(ref) : 0)), motivo
      };
      lotes.put(lote);
      valor = lote.costoTotal;
    }
    valor = Math.round(valor);
    registrar(tx, 'ajuste', p,
      `Ajuste de almacén — ${p.nombre}: ${actual} → ${real} u (${dif > 0 ? '+' : ''}${dif}) · ${motivo}${n ? ': ' + n : ''} · ${dif < 0 ? 'pérdida' : 'valor'} al costo ${din(valor)}`,
      { motivo, diferencia: dif, valor });
    await fin;
    return { diferencia: dif, valor };
  }

  /* Corrige el precio de compra (total) de una entrada ya registrada. */
  async function corregirCostoLote({ loteId, costoTotal }) {
    if (!Number.isInteger(costoTotal) || costoTotal < 1) throw new Error('Falta el precio de compra.');
    const db = await abrir();
    const tx = db.transaction(['productos', 'lotes', 'movimientos'], 'readwrite');
    const fin = terminar(tx);
    fin.catch(() => {});
    const l = await pedir(tx.objectStore('lotes').get(loteId));
    if (!l) { tx.abort(); throw new Error('No se encontró la entrada.'); }
    if (l.presentacion === 'Ajuste') { tx.abort(); throw new Error('Los ajustes no se corrigen aquí.'); }
    if (l.costoTotal === costoTotal) { tx.abort(); throw new Error('Ese ya es el precio registrado.'); }
    const p = await pedir(tx.objectStore('productos').get(l.productoId));
    const antes = l.costoTotal;
    l.costoTotal = costoTotal;
    tx.objectStore('lotes').put(l);
    registrar(tx, 'correccion', p,
      `Precio de compra corregido — ${p ? p.nombre : '?'}: entrada del ${fechaCorta(l.fecha)} (${l.cantidad} × ${l.presentacion}): total ${din(antes)} → ${din(costoTotal)} · costo por unidad ${dinU(antes / l.unidades)} → ${dinU(costoU(l))}`);
    await fin;
  }

  /* Anula una entrada que todavía no se ha tocado (nada enviado ni ajustado). */
  async function anularEntrada(loteId) {
    const db = await abrir();
    const tx = db.transaction(['productos', 'lotes', 'movimientos'], 'readwrite');
    const fin = terminar(tx);
    fin.catch(() => {});
    const l = await pedir(tx.objectStore('lotes').get(loteId));
    if (!l) { tx.abort(); throw new Error('No se encontró la entrada.'); }
    if (l.presentacion === 'Ajuste') { tx.abort(); throw new Error('Un ajuste no se anula: haz otro ajuste.'); }
    if (l.almacen !== l.unidades || l.cafeteria !== 0) {
      tx.abort();
      throw new Error('Esa entrada ya se usó (hay unidades enviadas o ajustadas). Corrige la diferencia con un ajuste de inventario.');
    }
    const p = await pedir(tx.objectStore('productos').get(l.productoId));
    tx.objectStore('lotes').delete(loteId);
    registrar(tx, 'anulacion', p,
      `Entrada anulada — ${p ? p.nombre : '?'}: ${l.cantidad} × ${l.presentacion}${l.unidadesPor > 1 ? ` de ${l.unidadesPor} u` : ''} del ${fechaCorta(l.fecha)} (total ${din(l.costoTotal)})`);
    await fin;
  }

  /* NOMBRE DEL ESTABLECIMIENTO (viaja a la tablet de los dependientes al sincronizar). */
  async function guardarEstablecimiento(nombre) {
    const n = limpiar(nombre);
    if (!n) throw new Error('Escribe el nombre del establecimiento.');
    if (n.length > 60) throw new Error('El nombre es demasiado largo (máximo 60 letras).');
    const db = await abrir();
    const tx = db.transaction(['config', 'pendientes', 'movimientos'], 'readwrite');
    const fin = terminar(tx);
    fin.catch(() => {});
    const cfg = tx.objectStore('config');
    const reg = await pedir(cfg.get('establecimiento'));
    const antes = reg ? reg.valor : null;
    if (antes !== n) {
      cfg.put({ clave: 'establecimiento', valor: n });
      await subirVersion(cfg);
      const texto = antes ? `Nombre del establecimiento: ${antes} → ${n}` : `Nombre del establecimiento: ${n}`;
      tx.objectStore('pendientes').put({ id: nuevoId(), tipo: 'establecimiento', texto, fecha: Date.now() });
      registrar(tx, 'ajustes', null, texto);
    }
    await fin;
    return n;
  }

  /* DEPENDIENTES. Cada uno tiene nombre y un código de 6 números (visible para el administrador).
     Eliminar = marcar como eliminado: el registro se conserva para su historial de ventas. */
  const CODIGO_OK = /^\d{6}$/;
  const listarDependientes = () => todos('dependientes');

  async function cambioDependiente(tx, d, textos) {
    if (!textos.length) return;
    await subirVersion(tx.objectStore('config'));
    for (const t of textos) {
      tx.objectStore('pendientes').put({ id: nuevoId(), tipo: 'dependiente', texto: t, fecha: Date.now() });
      registrar(tx, 'dependiente', null, t, { dependienteId: d.id }); // el código nunca se escribe en el registro
    }
  }

  async function guardarDependiente({ id, nombre, codigo }) {
    const n = limpiar(nombre);
    const c = String(codigo == null ? '' : codigo).trim();
    const db = await abrir();
    const tx = db.transaction(['dependientes', 'pendientes', 'config', 'movimientos'], 'readwrite');
    const fin = terminar(tx);
    fin.catch(() => {});
    const st = tx.objectStore('dependientes');
    const todosD = await pedir(st.getAll());
    const vivos = todosD.filter(d => !d.eliminado && d.id !== id);
    let error = null;
    if (!n) error = 'Falta el nombre del dependiente.';
    else if (!CODIGO_OK.test(c)) error = 'El código debe tener exactamente 6 números.';
    else if (vivos.some(d => normN(d.nombre) === normN(n))) error = 'Ya hay un dependiente con ese nombre.';
    else if (vivos.some(d => d.codigo === c)) error = 'Ese código ya lo usa otro dependiente. Elige otro.';
    const previo = id ? todosD.find(d => d.id === id) : null;
    if (!error && id && (!previo || previo.eliminado)) error = 'No se encontró el dependiente.';
    if (error) { tx.abort(); throw new Error(error); }

    const d = previo
      ? { ...previo, nombre: n, codigo: c }
      : { id: nuevoId(), nombre: n, codigo: c, activo: true, eliminado: false, creado: Date.now() };
    st.put(d);
    const textos = [];
    if (!previo) textos.push(`Dependiente nuevo: ${n}`);
    else {
      if (previo.nombre !== n) textos.push(`Dependiente renombrado: ${previo.nombre} → ${n}`);
      if (previo.codigo !== c) textos.push(`Código de ${n} cambiado`);
    }
    await cambioDependiente(tx, d, textos);
    await fin;
    return d;
  }

  async function cambiarEstadoDependiente(id, activo) {
    const db = await abrir();
    const tx = db.transaction(['dependientes', 'pendientes', 'config', 'movimientos'], 'readwrite');
    const fin = terminar(tx);
    fin.catch(() => {});
    const st = tx.objectStore('dependientes');
    const d = await pedir(st.get(id));
    if (!d || d.eliminado) { tx.abort(); throw new Error('No se encontró el dependiente.'); }
    if (!!d.activo !== !!activo) {
      d.activo = !!activo;
      st.put(d);
      await cambioDependiente(tx, d, [`Dependiente ${activo ? 'activado' : 'desactivado'}: ${d.nombre}`]);
    }
    await fin;
    return d;
  }

  async function eliminarDependiente(id) {
    const db = await abrir();
    const tx = db.transaction(['dependientes', 'pendientes', 'config', 'movimientos'], 'readwrite');
    const fin = terminar(tx);
    fin.catch(() => {});
    const st = tx.objectStore('dependientes');
    const d = await pedir(st.get(id));
    if (!d || d.eliminado) { tx.abort(); throw new Error('No se encontró el dependiente.'); }
    d.eliminado = true;
    d.activo = false;
    d.fechaEliminado = Date.now();
    st.put(d);
    await cambioDependiente(tx, d, [`Dependiente eliminado: ${d.nombre} (su historial se conserva)`]);
    await fin;
    return d;
  }

  /* COPIA DE SEGURIDAD */
  async function exportarTodo() {
    const db = await abrir();
    const tx = db.transaction(ALMACENES);
    const datos = {};
    for (const nombre of ALMACENES) datos[nombre] = await pedir(tx.objectStore(nombre).getAll());
    // La contraseña y el código de recuperación NO van en la copia: son de este dispositivo.
    datos.config = datos.config.filter(f => f.clave !== 'seguridad');
    return { app: 'cafeteria-admin', formato: 1, fecha: Date.now(), datos };
  }

  async function marcarCopia() {
    const db = await abrir();
    const tx = db.transaction(['config'], 'readwrite');
    const fin = terminar(tx);
    tx.objectStore('config').put({ clave: 'ultimaCopia', valor: Date.now() });
    await fin;
  }

  function validarCopia(copia) {
    if (!copia || copia.app !== 'cafeteria-admin' || !copia.datos) throw new Error('Este archivo no es una copia de seguridad de la cafetería.');
    if (copia.formato !== 1) throw new Error('Esta copia es de una versión que esta app no reconoce.');
    for (const nombre of OBLIGATORIOS) {
      if (!Array.isArray(copia.datos[nombre])) throw new Error(`La copia está incompleta (falta «${nombre}»).`);
    }
    if (copia.datos.dependientes !== undefined && !Array.isArray(copia.datos.dependientes)) {
      throw new Error('La copia tiene dependientes dañados.');
    }
    for (const d of copia.datos.dependientes || []) {
      if (!d || typeof d.id !== 'string' || typeof d.nombre !== 'string') throw new Error('La copia tiene dependientes dañados.');
    }
    for (const p of copia.datos.productos) {
      if (!p || typeof p.id !== 'string' || typeof p.nombre !== 'string' || !Array.isArray(p.presentaciones)) {
        throw new Error('La copia tiene productos dañados.');
      }
    }
    for (const l of copia.datos.lotes) {
      if (!l || typeof l.id !== 'string' || typeof l.productoId !== 'string'
        || !['almacen', 'cafeteria', 'unidades', 'costoTotal'].every(k => Number.isFinite(l[k]))) {
        throw new Error('La copia tiene entradas dañadas.');
      }
    }
    return true;
  }

  /* Reemplaza TODO lo que hay por el contenido de la copia (todo o nada). */
  async function restaurarTodo(copia) {
    validarCopia(copia);
    const db = await abrir();
    const tx = db.transaction(ALMACENES, 'readwrite');
    const fin = terminar(tx);
    fin.catch(() => {});
    // La contraseña de este dispositivo se conserva: una copia nunca la cambia ni la quita.
    const seguridad = await pedir(tx.objectStore('config').get('seguridad'));
    for (const nombre of ALMACENES) {
      const st = tx.objectStore(nombre);
      st.clear();
      for (const fila of copia.datos[nombre] || []) {
        if (nombre === 'config' && fila.clave === 'seguridad') continue;
        st.put(fila);
      }
    }
    if (seguridad) tx.objectStore('config').put(seguridad);
    registrar(tx, 'restauracion', null,
      `Copia de seguridad restaurada (copia del ${new Date(copia.fecha).toLocaleString('es')}): ${copia.datos.productos.length} productos, ${copia.datos.lotes.length} entradas, ${(copia.datos.dependientes || []).length} dependientes`);
    await fin;
  }

  return {
    nuevoId, MOTIVOS,
    listarProductos, listarLotes, listarPendientes, listarMovimientos, listarDependientes, leerConfig, guardarConfig, anotar,
    guardarEstablecimiento, guardarDependiente, cambiarEstadoDependiente, eliminarDependiente,
    registrarEntrada, enviarACafeteria, editarProducto, ajustarAlmacen, corregirCostoLote, anularEntrada,
    exportarTodo, marcarCopia, restaurarTodo
  };
})();
