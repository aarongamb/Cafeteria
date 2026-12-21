/* db.js — Base de datos local de la cafetería (app del administrador, IndexedDB).
   Todo se guarda en el propio dispositivo; no necesita internet.

   Conceptos:
   - producto: nombre, categoría y presentaciones de VENTA (Unidad, Caja, Lote) con su precio.
   - lote: cada entrada de almacén con su costo. Guarda cuántas unidades quedan en almacén
     y cuántas se enviaron a cafetería. Al enviar se toma del lote más viejo primero (FIFO).
   - pendientes: cambios que los dependientes todavía no tienen (precios, envíos, cambios de nombre).
   - Todo el dinero se guarda en centavos (enteros) para evitar errores de decimales.
*/

const DB = (() => {
  const NOMBRE = 'cafeteria';
  const VERSION = 1;
  const TIPOS = ['Unidad', 'Caja', 'Lote'];
  let _db = null;

  function abrir() {
    if (_db) return Promise.resolve(_db);
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(NOMBRE, VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        db.createObjectStore('productos', { keyPath: 'id' });
        const lotes = db.createObjectStore('lotes', { keyPath: 'id' });
        lotes.createIndex('porProducto', 'productoId');
        db.createObjectStore('pendientes', { keyPath: 'id' });
        db.createObjectStore('config', { keyPath: 'clave' });
      };
      req.onsuccess = () => { _db = req.result; resolve(_db); };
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
  const limpiar = t => String(t == null ? '' : t).trim().replace(/\s+/g, ' ');
  const normN = t => limpiar(t).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  const presDe = (p, tipo) => p.presentaciones.find(x => x.nombre === tipo);

  async function todos(nombre) {
    const db = await abrir();
    return pedir(db.transaction(nombre).objectStore(nombre).getAll());
  }
  const listarProductos = () => todos('productos');
  const listarLotes = () => todos('lotes');
  const listarPendientes = () => todos('pendientes');

  async function leerConfig(clave, porDefecto) {
    const db = await abrir();
    const r = await pedir(db.transaction('config').objectStore('config').get(clave));
    return r ? r.valor : porDefecto;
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
     No se anota como pendiente: los dependientes se enteran cuando se envía a cafetería. */
  async function registrarEntrada({ nombre, categoria, tipo, unidadesPor, cantidad, precioCompra }) {
    const n = limpiar(nombre);
    if (!n) throw new Error('Falta el nombre del producto.');
    const por = tipo === 'Unidad' ? 1 : unidadesPor;
    validarCantidadYUnidades(tipo, cantidad, por);
    if (!Number.isInteger(precioCompra) || precioCompra < 1) throw new Error('Falta el precio de compra.');

    const db = await abrir();
    const tx = db.transaction(['productos', 'lotes'], 'readwrite');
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
        presentaciones: [{ nombre: 'Unidad', unidades: 1, precioVenta: null }]
      };
    } else if (p.activo === false) {
      p.activo = true;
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
    const tx = db.transaction(['productos', 'lotes', 'pendientes', 'config'], 'readwrite');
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
    for (const l of delProducto) {
      if (faltan <= 0) break;
      const toma = Math.min(l.almacen, faltan);
      if (toma > 0) {
        l.almacen -= toma;
        l.cafeteria += toma;
        faltan -= toma;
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
    }

    pend.put({
      id: nuevoId(),
      tipo: 'envio',
      texto: `Enviado a cafetería: ${cantidad} × ${tipo}${por > 1 ? ` de ${por} u` : ''} de ${p.nombre} (${unidades} u)`,
      fecha: Date.now()
    });
    await fin;
  }

  /* Cambia nombre, categoría o archiva/reactiva un producto. */
  async function editarProducto(id, cambios) {
    const db = await abrir();
    const tx = db.transaction(['productos', 'pendientes', 'config'], 'readwrite');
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

    const avisos = [];
    if (nuevo.nombre !== p.nombre || nuevo.categoria !== p.categoria) {
      avisos.push(['producto_editado', `Producto editado: ${p.nombre}${nuevo.nombre !== p.nombre ? ' → ' + nuevo.nombre : ''}${nuevo.categoria !== p.categoria ? ` (categoría: ${nuevo.categoria})` : ''}`]);
    }
    if (p.activo !== false && nuevo.activo === false) avisos.push(['producto_archivado', `Producto archivado: ${nuevo.nombre}`]);
    if (p.activo === false && nuevo.activo !== false) avisos.push(['producto_reactivado', `Producto reactivado: ${nuevo.nombre}`]);

    prods.put(nuevo);
    if (avisos.length) {
      await subirVersion(cfg);
      for (const [tipo, texto] of avisos) pend.put({ id: nuevoId(), tipo, texto, fecha: Date.now() });
    }
    await fin;
    return nuevo;
  }

  return { nuevoId, listarProductos, listarLotes, listarPendientes, leerConfig, registrarEntrada, enviarACafeteria, editarProducto };
})();
