/* db.js — Base de datos local de la cafetería (app del administrador, IndexedDB).
   Todo se guarda en el propio dispositivo; no necesita internet.

   Conceptos:
   - producto: nombre, categoría, stock mínimo y formatos libres (Rueda, Cajetilla, Cigarrillo, Caja, Lata…), cada uno con cuántas unidades trae y su precio de venta.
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
  const VERSION = 4; // v2 añadió "movimientos", v3 "dependientes" y v4 "envios"; los datos anteriores se conservan
  const MOTIVOS = ['Conteo físico', 'Rotura', 'Merma', 'Pérdida o robo', 'Vencido', 'Error de registro', 'Otro'];
  const ALMACENES = ['productos', 'lotes', 'pendientes', 'config', 'movimientos', 'dependientes', 'envios'];
  const OBLIGATORIOS = ['productos', 'lotes', 'pendientes', 'config', 'movimientos']; // 'dependientes' es opcional en copias antiguas
  let _db = null;
  let _orden = 0;

  function abrir() {
    if (_db) return Promise.resolve(_db);
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(NOMBRE, VERSION);
      req.onupgradeneeded = ev => {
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
        if (!db.objectStoreNames.contains('envios')) {
          db.createObjectStore('envios', { keyPath: 'id' });
          // Lo que ya se había enviado a cafetería antes de que existiera este registro: un envío por lote, en unidades.
          if (ev.oldVersion >= 1) {
            const t = req.transaction;
            t.objectStore('productos').getAll().onsuccess = e1 => {
              const prods = e1.target.result;
              t.objectStore('lotes').getAll().onsuccess = e2 => {
                for (const l of e2.target.result) {
                  if (!(l.cafeteria > 0)) continue;
                  const p = prods.find(x => x.id === l.productoId);
                  const base = p && p.presentaciones.find(x => x.unidades === 1);
                  t.objectStore('envios').put({ id: 'previo-' + l.id, fecha: l.fecha, productoId: l.productoId, formato: base ? base.nombre : 'Unidad', cantidad: l.cafeteria, unidadesPor: 1, unidades: l.cafeteria });
                }
              };
            };
          }
        }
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
  /* ---------- sincronización con la app de los dependientes ---------- */

  const aB64 = u8 => btoa(String.fromCharCode(...u8));
  async function huellaCodigo(codigo, salt, iter) {
    const llave = await crypto.subtle.importKey('raw', new TextEncoder().encode(codigo), 'PBKDF2', false, ['deriveBits']);
    const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: iter }, llave, 256);
    return aB64(new Uint8Array(bits));
  }

  async function listarEnvios() {
    const db = await abrir();
    return pedir(db.transaction('envios').objectStore('envios').getAll());
  }

  /* Archivo de catálogo para la tablet de los dependientes. Sin costos, sin lotes, sin tu contraseña.
     Los códigos de los dependientes van como huella (no en claro). Siempre completo. */
  async function generarCatalogo() {
    const db = await abrir();
    const tx = db.transaction(['productos', 'dependientes', 'envios', 'config']);
    const [prods, deps, envios, version, est] = await Promise.all([
      pedir(tx.objectStore('productos').getAll()), pedir(tx.objectStore('dependientes').getAll()),
      pedir(tx.objectStore('envios').getAll()), pedir(tx.objectStore('config').get('versionCatalogo')),
      pedir(tx.objectStore('config').get('establecimiento'))
    ]);
    const activos = prods.filter(p => p.activo !== false);
    const ids = new Set(activos.map(p => p.id));
    const dependientes = [];
    for (const dep of deps.filter(x => !x.eliminado)) {
      const salt = crypto.getRandomValues(new Uint8Array(16));
      dependientes.push({ id: dep.id, nombre: dep.nombre, activo: dep.activo !== false, salt: aB64(salt), hash: await huellaCodigo(dep.codigo, salt, 100000), iter: 100000 });
    }
    return {
      app: 'cafeteria-catalogo', formato: 1, generado: Date.now(),
      establecimiento: est ? est.valor : 'Cafetería', version: version ? version.valor : 0,
      productos: activos.map(p => ({
        id: p.id, nombre: p.nombre, categoria: p.categoria,
        formatos: p.presentaciones.map(f => ({ nombre: f.nombre, unidades: f.unidades, precio: f.precioVenta == null ? null : f.precioVenta }))
      })),
      dependientes,
      envios: envios.filter(e => ids.has(e.productoId)).sort((a, b) => a.fecha - b.fecha)
        .map(e => ({ id: e.id, fecha: e.fecha, productoId: e.productoId, formato: e.formato, cantidad: e.cantidad, unidadesPor: e.unidadesPor, unidades: e.unidades }))
    };
  }

  /* El administrador confirma que ya pasó el archivo a la tablet: se limpian los avisos. */
  async function marcarSincronizado() {
    const db = await abrir();
    const tx = db.transaction(['pendientes', 'config', 'movimientos'], 'readwrite');
    const fin = terminar(tx);
    fin.catch(() => {});
    const version = await pedir(tx.objectStore('config').get('versionCatalogo'));
    const n = (await pedir(tx.objectStore('pendientes').getAllKeys())).length;
    tx.objectStore('pendientes').clear();
    tx.objectStore('config').put({ clave: 'ultimaSync', valor: Date.now() });
    registrar(tx, 'sincronizacion', null, `Catálogo versión ${version ? version.valor : 0} pasado a los dependientes (${n} cambio${n === 1 ? '' : 's'} sincronizado${n === 1 ? '' : 's'})`);
    await fin;
  }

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

  const LEGADO = ['Unidad', 'Caja', 'Lote'];

  function validarFormato(n) {
    if (!n) throw new Error('Falta el nombre del formato.');
    if (n.length > 30) throw new Error('El nombre del formato es demasiado largo (máximo 30 letras).');
    if (normN(n) === 'ajuste') throw new Error('“Ajuste” es un nombre reservado.');
  }

  /* Precio de un formato calculado por proporción desde otro: siempre se redondea hacia ARRIBA a un entero.
     precioRef en centavos; devuelve centavos (múltiplo de 100). */
  function precioProporcional(precioRef, unidadesRef, unidades) {
    const centavos = Math.ceil((precioRef * unidades) / unidadesRef - 1e-9);
    return Math.ceil(centavos / 100 - 1e-9) * 100;
  }

  /* CADENA DE EMPAQUE. Ej: Rueda → 24 Cajetilla → 20 Cigarrillo.
     Devuelve [{nombre, unidades}] de mayor a menor; `unidades` = unidades pequeñas que trae UNA de ese formato.
     Acepta la forma nueva ({formato, niveles:[{nombre, por}]}) y la antigua ({tipo, unidadesPor}). */
  function armarCadena({ formato, tipo, niveles, unidadesPor }) {
    const nombre = limpiar(formato != null ? formato : tipo);
    if (!nombre) throw new Error('Elige el formato en que compraste.');
    let lv = niveles;
    if (!Array.isArray(lv)) {
      if (!LEGADO.includes(nombre)) throw new Error('Tipo no válido.');
      if (nombre !== 'Unidad' && (!Number.isInteger(unidadesPor) || unidadesPor < 2)) {
        throw new Error(`Las unidades por ${nombre.toLowerCase()} deben ser un número entero de 2 o más.`);
      }
      lv = nombre === 'Unidad' ? [] : [{ nombre: 'Unidad', por: unidadesPor }];
    }
    if (lv.length > 2) throw new Error('Dentro del formato de compra caben como máximo dos niveles más.');
    const nombres = [nombre, ...lv.map(x => limpiar(x.nombre))];
    nombres.forEach(validarFormato);
    if (new Set(nombres.map(normN)).size !== nombres.length) throw new Error('Los formatos de la cadena no pueden repetirse.');
    const pors = lv.map(x => x.por);
    pors.forEach((por, i) => {
      if (!Number.isInteger(por) || por < 2) {
        throw new Error(`Escribe cuántos ${nombres[i + 1].toLowerCase()} trae cada ${nombres[i].toLowerCase()} (número entero de 2 o más).`);
      }
    });
    const cadena = nombres.map((n, i) => ({ nombre: n, unidades: pors.slice(i).reduce((a, b) => a * b, 1) }));
    if (cadena[0].unidades > 1000000) throw new Error('Ese formato trae demasiadas unidades: revisa los números.');
    return cadena;
  }

  /* Pone la cadena en los formatos del producto (crea los que faltan, actualiza cuántas unidades trae cada uno). */
  function aplicarCadena(p, cadena) {
    const notas = [];
    const base = cadena[cadena.length - 1];
    const baseAnt = p.presentaciones.find(x => x.unidades === 1);
    if (baseAnt && normN(baseAnt.nombre) !== normN(base.nombre)) {
      const choque = p.presentaciones.find(x => normN(x.nombre) === normN(base.nombre));
      if (choque) throw new Error(`En ${p.nombre}, “${choque.nombre}” ya está registrado con ${choque.unidades} unidades: no puede ser también la unidad más pequeña.`);
      notas.push(`la unidad más pequeña pasa de “${baseAnt.nombre}” a “${base.nombre}”`);
      baseAnt.nombre = base.nombre;
    }
    for (const f of cadena) {
      const pr = p.presentaciones.find(x => normN(x.nombre) === normN(f.nombre));
      if (!pr) {
        p.presentaciones.push({ nombre: f.nombre, unidades: f.unidades, precioVenta: null });
      } else if (pr.unidades !== f.unidades) {
        if (pr.unidades === 1 || f.unidades === 1) {
          throw new Error(`En ${p.nombre}, “${pr.nombre}” ya está registrado con ${pr.unidades} unidad${pr.unidades === 1 ? '' : 'es'}: ahora no puede traer ${f.unidades}.`);
        }
        notas.push(`${pr.nombre} ahora trae ${f.unidades} u (antes ${pr.unidades})${pr.precioVenta != null ? ': revisa su precio de venta' : ''}`);
        pr.unidades = f.unidades;
      }
    }
    return notas;
  }

  const etiquetaPres = pr => `${pr.nombre}${pr.unidades > 1 ? ` (${pr.unidades} u)` : ''}`;

  /* Fija los precios de venta de varios formatos de un producto.
     precios: { nombreFormato: centavos | null (no se vende) }. ref: formato desde el que se calcularon los demás.
     manuales: formatos cuyo precio puso el administrador a mano (el resto son calculados).
     Devuelve los textos de los precios que cambiaron. */
  function aplicarPrecios(p, precios, ref, manuales, refPrecio) {
    const cambios = [];
    const man = new Set(manuales || []);
    for (const pr of p.presentaciones) {
      if (!Object.prototype.hasOwnProperty.call(precios, pr.nombre)) continue;
      const nuevo = precios[pr.nombre];
      if (nuevo !== null && (!Number.isInteger(nuevo) || nuevo < 1)) throw new Error(`El precio de venta de ${pr.nombre} no es válido.`);
      const antes = pr.precioVenta == null ? null : pr.precioVenta;
      if (antes !== nuevo) {
        if (antes == null) cambios.push(`Precio nuevo — ${p.nombre}: ${etiquetaPres(pr)} ${din(nuevo)}`);
        else if (nuevo == null) cambios.push(`Ya no se vende por ${pr.nombre} — ${p.nombre}`);
        else cambios.push(`Precio cambiado — ${p.nombre}: ${etiquetaPres(pr)} ${din(antes)} → ${din(nuevo)}`);
        pr.precioVenta = nuevo;
      }
      if (nuevo != null && man.has(pr.nombre)) pr.manual = true; else delete pr.manual;
    }
    /* El formato de referencia puede no venderse: por eso se guarda también su precio. */
    const refPr = p.presentaciones.find(x => x.nombre === ref);
    if (refPr && Number.isInteger(refPrecio) && refPrecio >= 1) { p.refPres = ref; p.refPrecio = refPrecio; }
    else if (refPr && refPr.precioVenta != null) { p.refPres = ref; p.refPrecio = refPr.precioVenta; }
    else { delete p.refPres; delete p.refPrecio; }
    return cambios;
  }

  /* Si hubo cambios de precio: sube la versión y deja un pendiente por cada uno. */
  async function anotarCambiosPrecio(tx, p, cambios) {
    if (!cambios.length) return;
    await subirVersion(tx.objectStore('config'));
    for (const texto of cambios) {
      tx.objectStore('pendientes').put({ id: nuevoId(), tipo: 'precio', texto, fecha: Date.now() });
      registrar(tx, 'precio', p, texto);
    }
  }

  /* El stock mínimo se guarda siempre en unidades pequeñas (stockMinimo), y además, si el administrador
     lo eligió en otro formato (ej: 5 cajetillas), cuál era (stockMinimoFormato / stockMinimoCant) para mostrarlo así. */
  function fijarMinimoFormato(p, formato, cant) {
    if (formato && Number.isInteger(cant) && cant > 0 && (p.stockMinimo || 0) > 0) { p.stockMinimoFormato = formato; p.stockMinimoCant = cant; }
    else { delete p.stockMinimoFormato; delete p.stockMinimoCant; }
  }

  function validarCantidad(cantidad) {
    if (!Number.isInteger(cantidad) || cantidad < 1) throw new Error('La cantidad debe ser un número entero mayor que 0.');
  }

  /* ENTRADA AL ALMACÉN.
     Se compra en un formato (ej: Rueda) que contiene otros (24 Cajetilla, y cada una 20 Cigarrillo).
     Si el producto no existe (se compara el nombre sin mayúsculas ni tildes) se crea aquí.
     Crea un lote con su costo total; el costo por unidad es costoTotal / unidades.
     stockMinimo (opcional): unidades en almacén a partir de las cuales se avisa.
     precios / ref / manuales (opcionales): precios de venta de los formatos, ya calculados por la pantalla. */
  async function registrarEntrada({ nombre, categoria, formato, tipo, niveles, unidadesPor, cantidad, precioCompra, stockMinimo, minimoFormato, minimoCant, precios, ref, refPrecio, manuales }) {
    const n = limpiar(nombre);
    if (!n) throw new Error('Falta el nombre del producto.');
    const cadena = armarCadena({ formato, tipo, niveles, unidadesPor });
    validarCantidad(cantidad);
    if (!Number.isInteger(precioCompra) || precioCompra < 1) throw new Error('Falta el precio de compra.');
    if (stockMinimo != null && (!Number.isInteger(stockMinimo) || stockMinimo < 0)) throw new Error('El stock mínimo debe ser un número entero (0 o más).');
    const compra = cadena[0];
    const por = compra.unidades;

    const db = await abrir();
    const tx = db.transaction(['productos', 'lotes', 'movimientos', 'pendientes', 'config'], 'readwrite');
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
        presentaciones: []
      };
    } else if (p.activo === false) {
      p.activo = true;
    }
    let notaMinimo = '';
    if (stockMinimo != null && stockMinimo !== (p.stockMinimo || 0)) {
      p.stockMinimo = stockMinimo;
      notaMinimo = stockMinimo > 0 ? ` · aviso de stock mínimo: ${stockMinimo} u` : ' · aviso de stock mínimo quitado';
    }
    if (stockMinimo != null) {
      fijarMinimoFormato(p, limpiar(minimoFormato), minimoCant);
      if (p.stockMinimoFormato && notaMinimo) notaMinimo = ` · aviso de stock mínimo: ${p.stockMinimoCant} × ${p.stockMinimoFormato.toLowerCase()} (${stockMinimo} u)`;
    }
    let notas;
    try { notas = aplicarCadena(p, cadena); } catch (e) { tx.abort(); throw e; }
    let cambios = [];
    if (precios) {
      try { cambios = aplicarPrecios(p, precios, ref, manuales, refPrecio); } catch (e) { tx.abort(); throw e; }
    }
    prods.put(p);

    const unidades = cantidad * por;
    const lote = {
      id: nuevoId(),
      productoId: p.id,
      fecha: Date.now(),
      presentacion: compra.nombre,
      cantidad,
      unidadesPor: por,
      unidades,
      almacen: unidades,
      cafeteria: 0,
      costoTotal: Math.round(cantidad * precioCompra),
      cadena
    };
    tx.objectStore('lotes').put(lote);
    const detalle = cadena.length > 2 ? ` (${cadena.slice(1).map((f, i) => `${i === 0 ? cadena[0].unidades / f.unidades : cadena[1].unidades / f.unidades} ${f.nombre.toLowerCase()}`).join(' × ')})` : '';
    registrar(tx, 'entrada', p,
      `Entrada${nuevo ? ' (producto nuevo)' : ''}: ${cantidad} × ${compra.nombre}${por > 1 ? ` de ${por} u` : ''}${detalle} de ${p.nombre} · ${unidades} u · costo por unidad ${dinU(costoU(lote))} (total ${din(lote.costoTotal)})${notaMinimo}${notas.length ? ' · ' + notas.join(' · ') : ''}`);
    await anotarCambiosPrecio(tx, p, cambios);
    await fin;
    return { producto: p, lote, nuevo };
  }

  /* SALIDA A CAFETERÍA.
     Se envía en cualquier formato del producto y se fijan los precios de venta.
     Las unidades se toman del lote más viejo primero (FIFO).
     Si algún precio cambia, sube la versión y queda pendiente.
     Forma nueva: precios (todos los formatos), ref, manuales. Forma antigua: precioVenta del formato enviado. */
  async function enviarACafeteria({ productoId, tipo, unidadesPor, cantidad, precioVenta, precios, ref, refPrecio, manuales }) {
    validarCantidad(cantidad);

    const db = await abrir();
    const tx = db.transaction(['productos', 'lotes', 'pendientes', 'config', 'movimientos', 'envios'], 'readwrite');
    const fin = terminar(tx);
    fin.catch(() => {});
    const prods = tx.objectStore('productos');
    const lotes = tx.objectStore('lotes');
    const pend = tx.objectStore('pendientes');

    const p = await pedir(prods.get(productoId));
    if (!p) { tx.abort(); throw new Error('No se encontró el producto.'); }
    const falla = msg => { tx.abort(); throw new Error(msg); };

    let pr = p.presentaciones.find(x => x.nombre === tipo);
    const por = tipo === 'Unidad' ? 1 : (unidadesPor != null ? unidadesPor : (pr ? pr.unidades : undefined));
    if (!Number.isInteger(por) || por < 1) falla('Faltan las unidades de ese formato.');
    if (LEGADO.includes(tipo) && tipo !== 'Unidad' && por < 2) falla(`Las unidades por ${tipo.toLowerCase()} deben ser un número entero de 2 o más.`);
    if (!precios && (!Number.isInteger(precioVenta) || precioVenta < 1)) falla('Falta el precio de venta.');
    const unidades = cantidad * por;

    const delProducto = await pedir(lotes.index('porProducto').getAll(productoId));
    delProducto.sort((a, b) => a.fecha - b.fecha);
    const disponible = delProducto.reduce((s, l) => s + l.almacen, 0);
    if (disponible < unidades) falla(`En almacén solo hay ${disponible} unidades de ${p.nombre}.`);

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

    if (!pr) { pr = { nombre: tipo, unidades: por, precioVenta: null }; p.presentaciones.push(pr); }
    const antesUnidades = pr.unidades;
    pr.unidades = por;
    let cambios;
    try {
      cambios = aplicarPrecios(p, precios || { [tipo]: precioVenta }, precios ? ref : pr.nombre, precios ? manuales : [], precios ? refPrecio : precioVenta);
    } catch (e) { tx.abort(); throw e; }
    if (!p.presentaciones.some(x => x.precioVenta != null)) falla('Falta el precio de venta.');
    if (antesUnidades !== por && !cambios.length) {
      cambios.push(`Precio cambiado — ${p.nombre}: ${etiquetaPres(pr)} ${din(pr.precioVenta || 0)} (antes ${antesUnidades} u por ${tipo.toLowerCase()})`);
    } else if (antesUnidades !== por) {
      cambios[cambios.length - 1] += ` (antes ${antesUnidades} u por ${tipo.toLowerCase()})`;
    }
    prods.put(p);
    await anotarCambiosPrecio(tx, p, cambios);

    const textoEnvio = `${cantidad} × ${tipo}${por > 1 ? ` de ${por} u` : ''} de ${p.nombre} (${unidades} u)`;
    pend.put({ id: nuevoId(), tipo: 'envio', texto: `Enviado a cafetería: ${textoEnvio}`, fecha: Date.now() });
    tx.objectStore('envios').put({ id: nuevoId(), fecha: Date.now(), productoId: p.id, formato: tipo, cantidad, unidadesPor: por, unidades });
    const precioEnv = pr.precioVenta != null ? ` · precio ${din(pr.precioVenta)} por ${tipo.toLowerCase()}` : '';
    registrar(tx, 'salida', p, `Salida a cafetería: ${textoEnvio}${precioEnv} · costo ${din(Math.round(costo))}`);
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
    if (cambios.stockMinimo !== undefined) {
      nuevo.stockMinimo = cambios.stockMinimo;
      fijarMinimoFormato(nuevo, limpiar(cambios.minimoFormato), cambios.minimoCant);
    }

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
    if ((nuevo.stockMinimo || 0) !== (p.stockMinimo || 0) || nuevo.stockMinimoFormato !== p.stockMinimoFormato || nuevo.stockMinimoCant !== p.stockMinimoCant) {
      const f = x => (x.stockMinimoFormato ? ` (${x.stockMinimoCant} × ${x.stockMinimoFormato.toLowerCase()})` : '');
      registrar(tx, 'edicion', nuevo, `Stock mínimo de ${nuevo.nombre}: ${p.stockMinimo || 0} u${f(p)} → ${nuevo.stockMinimo || 0} u${f(nuevo)}`);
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
    registrarEntrada, enviarACafeteria, precioProporcional, editarProducto, ajustarAlmacen, corregirCostoLote, anularEntrada,
    exportarTodo, marcarCopia, restaurarTodo, generarCatalogo, marcarSincronizado, listarEnvios
  };
})();
