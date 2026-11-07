// @tag core
// @define Ext.Boot

var Ext = Ext || {};

//<editor-fold desc="Boot">
/**
 * Ext.Boot: cargador de scripts y CSS, y detector de plataforma. Se ejecuta antes que el resto del framework.
 *
 * Se mantiene en ES5 a propósito: debe correr en navegadores legacy (IE8+) y antes de cualquier polyfill.
 *
 * @class Ext.Boot
 * @singleton
 * @private
 */
Ext.Boot = Ext.Boot || (function (emptyFn) {

    const doc = document,
        isBrowser = typeof window !== 'undefined',
        cssRe = /\.css(?:\?|$)/i,
        resolverEl = doc.createElement('a'),
        _emptyArray = [],
        _assetConfig = {},
        _tags = (Ext.platformTags = {}),

        _environment = {
            browser: isBrowser,
            node: !isBrowser && typeof require === 'function',
            phantom: isBrowser && !!(window._phantom || window.callPhantom ||
                /PhantomJS/.test(navigator.userAgent))
        },

        _config = {
            /**
             * @cfg {Boolean} [disableCaching=true]
             * `true` añade un timestamp a las URLs de scripts para evitar caché.
             * Se desactiva con `?cache` o `?disableCacheBuster` en la URL, con la cookie `ext-cache=1`
             * o cuando la página no se sirve por http(s).
             */
            disableCaching: !(/[?&](?:cache|disableCacheBuster)\b/i.test(location.search) ||
                !/http[s]?:/i.test(location.href) ||
                /(^|[ ;])ext-cache=1/.test(doc.cookie)),

            /** @cfg {String} [disableCachingParam="_dc"] Nombre del parámetro del cache buster. */
            disableCachingParam: '_dc',

            /**
             * @cfg {Boolean} loadDelay
             * Retardo en ms entre inyecciones asíncronas de scripts (evita stack overflow en algunos UA).
             * `false` desactiva el retardo.
             */
            loadDelay: false,

            /**
             * @cfg {Boolean} preserveScripts
             * `false` elimina los elementos script/link tras cargarlos; `true` los conserva
             * (compatibilidad con depuradores y mejor rendimiento de carga).
             */
            preserveScripts: true,

            /** @cfg {String} [charset=UTF-8] Charset de los scripts dinámicos. */
            charset: 'UTF-8'
        },

        // ---------------------------------------------------------------------
        // Utilidades
        // ---------------------------------------------------------------------

        /** Copia propiedades de `config` (y opcionalmente de `defaults`) sobre `object`. */
        _apply = function (object, config, defaults) {
            if (defaults) {
                _apply(object, defaults);
            }
            if (object && config && typeof config === 'object') {
                for (const key in config) {
                    object[key] = config[key];
                }
            }
            return object;
        },

        /**
         * Copia las propiedades de cada origen en `target`.
         * @param {Object} target
         * @param {Boolean} lowerCase Si es `true`, normaliza las claves a minúsculas.
         * @param {Object[]} sources
         */
        _merge = function (target, lowerCase, sources) {
            let s, src, key;
            for (s = 0; s < sources.length; s++) {
                src = sources[s];
                if (typeof src === 'object') {
                    for (key in src) {
                        target[lowerCase ? key.toLowerCase() : key] = src[key];
                    }
                }
            }
            return target;
        },

        /** Claves propias de un objeto. */
        _keys = Object.keys ?
            function (object) {
                return object ? Object.keys(object) : [];
            } :
            function (object) {
                let keys = [],
                    property;

                for (property in object) {
                    if (object.hasOwnProperty(property)) {
                        keys.push(property);
                    }
                }
                return keys;
            },

        /** Escapa caracteres especiales de RegExp. */
        _escapeRe = function (str) {
            return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        },

        /** Log de depuración: no-op en producción. */
        _debug = function () {},

        // Métodos compartidos por Request y Entry para notificar a sus listeners onDone.
        listenerMixin = {
            onDone: function (listener) {
                if (this.done) {
                    listener(this);
                } else {
                    (this.listeners || (this.listeners = [])).push(listener);
                }
            },

            fireListeners: function () {
                let listeners = this.listeners,
                    listener;

                if (listeners) {
                    while ((listener = listeners.shift())) {
                        listener(this);
                    }
                }
            }
        },

        // ---------------------------------------------------------------------
        // Detección de plataforma (funciones puras sobre el user agent)
        // ---------------------------------------------------------------------

        /** Detecta el navegador. Si la UA reporta varios (p. ej. Edge), gana el de mayor prioridad. */
        detectBrowsers = function (ua) {
            let browsers = {},
                prefixes = Boot.browserPrefixes,
                priority = Boot.browserPriority,
                matched = false,
                i, key, match, version, mode, ie, maxIE;

            for (i = 0; i < priority.length; i++) {
                key = priority[i];
                version = 0;

                if (!matched) {
                    match = ua.match(new RegExp('(' + prefixes[key] + ')([\\w\\._]+)'));
                    version = match ? parseInt(match[2], 10) : 0;
                    if (version) {
                        matched = true;
                    }
                }
                browsers[key] = version;
            }

            // IE: el modo de documento manda sobre la versión reportada por la UA.
            if (browsers.ie) {
                mode = doc.documentMode;
                if (mode >= 8) {
                    browsers.ie = mode;
                }
            }

            // Atajos ie8, ie8m (<=), ie8p (>=) para cada versión de IE.
            ie = browsers.ie || false;
            maxIE = Math.max(ie, Boot.maxIEVersion);
            for (i = 8; i <= maxIE; ++i) {
                key = 'ie' + i;
                browsers[key + 'm'] = ie ? ie <= i : 0;
                browsers[key] = ie ? ie === i : 0;
                browsers[key + 'p'] = ie ? ie >= i : 0;
            }

            return browsers;
        },

        /** Detecta el sistema operativo. Si no se reconoce ninguno, usa los prefijos de respaldo. */
        detectOperatingSystems = function (ua) {
            let systems = {},
                osPrefixes = Boot.osPrefixes,
                fallbacks = Boot.fallbackOSPrefixes,
                activeCount = 0,
                keys = _keys(osPrefixes),
                i, key, match, version;

            for (i = 0; i < keys.length; i++) {
                key = keys[i];
                match = ua.match(new RegExp('(' + osPrefixes[key] + ')([^\\s;]+)'));

                // Algunos Android HTC y Kindle Fire no se identifican bien: versión forzada.
                if (match && (match[1] === 'HTC_' || match[1] === 'Silk/')) {
                    version = 2.3;
                } else {
                    version = match ? parseFloat(match[match.length - 1]) : 0;
                }

                if (version) {
                    activeCount++;
                }
                systems[key] = version;
            }

            keys = _keys(fallbacks);
            for (i = 0; i < keys.length; i++) {
                key = keys[i];
                if (activeCount === 0) {
                    systems[key] = ua.toLowerCase().match(new RegExp(fallbacks[key])) ? true : 0;
                } else {
                    systems[key] = 0;
                }
            }

            return systems;
        },

        /** Detecta dispositivos (iPhone, iPod, iPad). */
        detectDevices = function (ua) {
            let devices = {},
                prefixes = Boot.devicePrefixes,
                keys = _keys(prefixes),
                i, key;

            for (i = 0; i < keys.length; i++) {
                key = keys[i];
                devices[key] = ua.match(new RegExp(prefixes[key])) ? true : 0;
            }

            return devices;
        },

        /** Indica si el navegador soporta un evento DOM (p. ej. 'touchend'). */
        isEventSupported = function (name) {
            let eventName = 'on' + name.toLowerCase(),
                element = doc.createElement('div'),
                supported = eventName in element;

            if (!supported && element.setAttribute && element.removeAttribute) {
                element.setAttribute(eventName, '');
                supported = typeof element[eventName] === 'function';

                if (typeof element[eventName] !== 'undefined') {
                    element[eventName] = undefined;
                }
                element.removeAttribute(eventName);
            }

            return supported;
        },

        /** Devuelve `true` si la URL apunta a un origen local (file:, ionp:). */
        isLocalProtocol = function () {
            const loc = self.location || {};
            return loc.protocol === 'file:' || loc.protocol === 'ionp:';
        },

        // ---------------------------------------------------------------------
        // Gestión de peticiones (Request) y de recursos (Entry)
        // ---------------------------------------------------------------------

        /**
         * Request agrupa varias Entry y notifica cuando todas terminan.
         * Acepta una URL, un array de URLs o un objeto de configuración.
         */
        Request = function (cfg) {
            if (cfg.$isRequest) {
                return cfg;
            }

            cfg = cfg.url ? cfg : { url: cfg };

            let url = cfg.url,
                urls = url.charAt ? [url] : url,
                charset = cfg.charset || Boot.config.charset;

            _apply(cfg, { urls: urls, charset: charset });
            _apply(this, cfg);
        },

        /**
         * Entry es el token que gestiona la carga y evaluación de una URL concreta.
         * Notifica a todos los Request interesados en ella.
         */
        Entry = function (cfg) {
            if (cfg.$isEntry) {
                return cfg;
            }

            let manifest = Ext.manifest,
                loader = manifest && manifest.loader,
                cache = (cfg.cache !== undefined) ? cfg.cache : (loader && loader.cache),
                buster, busterParam;

            if (Boot.config.disableCaching) {
                // Sin valor explícito, se fuerza el buster con timestamp.
                if (cache === undefined) {
                    cache = false;
                }

                if (cache === false) {
                    buster = +new Date();
                } else if (cache !== true) {
                    buster = cache;
                }

                if (buster) {
                    busterParam = (loader && loader.cacheParam) || Boot.config.disableCachingParam;
                    buster = busterParam + '=' + buster;
                }
            }

            _apply(cfg, {
                charset: cfg.charset || Boot.config.charset,
                buster: buster,
                requests: []
            });
            _apply(this, cfg);
        };

    Request.prototype = _apply({
        $isRequest: true,

        createLoadOrderMap: function (loadOrder) {
            let map = {},
                i, element;

            for (i = 0; i < loadOrder.length; i++) {
                element = loadOrder[i];
                map[element.path] = element;
            }
            return map;
        },

        /**
         * Acumula en `indexMap` los índices de `index` y de todas sus dependencias.
         * Repite hasta alcanzar un punto fijo, lo que también cubre ciclos.
         */
        getLoadIndexes: function (index, indexMap, loadOrder, includeUses, skipLoaded) {
            let added = true,
                keys, item, entry, reqs, i, k, ridx;

            if (indexMap[index]) {
                return indexMap;
            }
            indexMap[index] = true;

            while (added) {
                added = false;
                keys = _keys(indexMap);

                for (k = 0; k < keys.length; k++) {
                    item = loadOrder[keys[k]];
                    if (!item) {
                        continue;
                    }

                    entry = Boot.getEntry(this.prepareUrl(item.path));
                    if (skipLoaded && entry && entry.done) {
                        continue;
                    }

                    reqs = (includeUses && item.uses) ? item.requires.concat(item.uses) : item.requires;
                    for (i = 0; i < reqs.length; i++) {
                        ridx = reqs[i];
                        if (!indexMap[ridx]) {
                            indexMap[ridx] = true;
                            added = true;
                        }
                    }
                }
            }

            return indexMap;
        },

        /** Convierte un mapa de índices en rutas, ordenadas por posición en loadOrder. */
        getPathsFromIndexes: function (indexMap, loadOrder) {
            let keys = _keys(indexMap),
                indexes = [],
                paths = [],
                i;

            for (i = 0; i < keys.length; i++) {
                if (indexMap[keys[i]]) {
                    indexes.push(keys[i]);
                }
            }

            indexes.sort(function (a, b) {
                return a - b;
            });

            for (i = 0; i < indexes.length; i++) {
                paths.push(loadOrder[indexes[i]].path);
            }
            return paths;
        },

        /** Expande una URL con sus dependencias según loadOrder. Las URLs sin mapear se conservan. */
        expandUrl: function (url, indexMap, includeUses, skipLoaded) {
            if (typeof url === 'string') {
                url = [url];
            }

            let loadOrder = this.loadOrder,
                unmapped = [],
                i, item;

            if (!loadOrder) {
                return url;
            }

            this.loadOrderMap = this.loadOrderMap || this.createLoadOrderMap(loadOrder);
            indexMap = indexMap || {};

            for (i = 0; i < url.length; i++) {
                item = this.loadOrderMap[url[i]];
                if (item) {
                    this.getLoadIndexes(item.idx, indexMap, loadOrder, includeUses, skipLoaded);
                } else {
                    unmapped.push(url[i]);
                }
            }

            return this.getPathsFromIndexes(indexMap, loadOrder).concat(unmapped);
        },

        /** Expande un conjunto de URLs eliminando duplicados. */
        expandUrls: function (urls, includeUses) {
            if (typeof urls === 'string') {
                urls = [urls];
            }

            let expanded = [],
                seen = {},
                i, j, tmp, url;

            for (i = 0; i < urls.length; i++) {
                tmp = this.expandUrl(urls[i], {}, includeUses, true);
                for (j = 0; j < tmp.length; j++) {
                    url = tmp[j];
                    if (!seen[url]) {
                        seen[url] = true;
                        expanded.push(url);
                    }
                }
            }

            return expanded.length ? expanded : urls;
        },

        /**
         * Expande las URLs una sola vez. Si se añadieron dependencias, la petición pasa a ser secuencial
         * para respetar el orden de carga.
         */
        expandLoadOrder: function () {
            let urls = this.urls,
                expanded;

            if (!this.expanded) {
                expanded = this.expandUrls(urls, true);
                this.expanded = true;
            } else {
                expanded = urls;
            }

            this.urls = expanded;

            if (urls.length !== expanded.length) {
                this.sequential = true;
            }

            return this;
        },

        getUrls: function () {
            this.expandLoadOrder();
            return this.urls;
        },

        prepareUrl: function (url) {
            return this.prependBaseUrl ? Boot.baseUrl + url : url;
        },

        /** Obtiene (y memoiza) las Entry de la petición. */
        getEntries: function () {
            if (!this.entries) {
                let urls = this.getUrls(),
                    entries = [],
                    i, entry;

                for (i = 0; i < urls.length; i++) {
                    entry = Boot.getEntry(this.prepareUrl(urls[i]), {
                        buster: this.buster,
                        charset: this.charset
                    });
                    entry.requests.push(this);
                    entries.push(entry);
                }
                this.entries = entries;
            }
            return this.entries;
        },

        /** Carga las Entry en orden. Si una no está lista, se reanuda cuando termine. */
        loadEntries: function (sync) {
            let me = this,
                entries = me.getEntries(),
                start = me.loadStart || 0,
                i, entry, ready;

            if (sync !== undefined) {
                me.sync = sync;
            }

            me.loaded = me.loaded || 0;
            me.loading = me.loading || entries.length;

            for (i = start; i < entries.length; i++) {
                entry = entries[i];
                ready = entry.loaded ? true : entry.load(me.sync);

                if (!ready) {
                    me.loadStart = i;
                    entry.onDone(function () {
                        me.loadEntries(sync);
                    });
                    break;
                }
            }

            me.processLoadedEntries();
        },

        /** Evalúa las Entry cargadas en orden y, cuando todas están listas, notifica. */
        processLoadedEntries: function () {
            let me = this,
                entries = me.getEntries(),
                i, entry;

            if (me.done) {
                return;
            }

            for (i = me.startIndex || 0; i < entries.length; i++) {
                entry = entries[i];

                if (!entry.loaded) {
                    me.startIndex = i;
                    return;
                }

                if (!entry.evaluated) {
                    entry.evaluate();
                }

                if (entry.error) {
                    me.error = true;
                }
            }

            me.notify();
        },

        /** Marca la petición como terminada y llama a success/failure (con o sin delay). */
        notify: function () {
            let me = this,
                error, fn, delay, scope;

            if (me.done) {
                return;
            }

            error = me.error;
            fn = me[error ? 'failure' : 'success'];
            delay = ('delay' in me) ? me.delay : (error ? 1 : Boot.config.chainDelay);
            scope = me.scope || me;
            me.done = true;

            if (fn) {
                if (delay === 0 || delay > 0) {
                    // Libera la pila y difiere la siguiente carga.
                    setTimeout(function () {
                        fn.call(scope, me);
                    }, delay);
                } else {
                    fn.call(scope, me);
                }
            }

            me.fireListeners();
            Boot.requestComplete(me);
        }
    }, listenerMixin);

    Entry.prototype = _apply({
        $isEntry: true,
        done: false,
        evaluated: false,
        loaded: false,

        isCrossDomain: function () {
            if (this.crossDomain === undefined) {
                this.crossDomain = this.getLoadUrl().indexOf(Boot.origin) !== 0;
            }
            return this.crossDomain;
        },

        isCss: function () {
            if (this.css === undefined) {
                if (this.url) {
                    const assetConfig = Boot.assetConfig[this.url];
                    this.css = assetConfig ? assetConfig.type === 'css' : cssRe.test(this.url);
                } else {
                    this.css = false;
                }
            }
            return this.css;
        },

        /** Crea (una vez) el elemento DOM: link para CSS, script para JS. */
        getElement: function (tag) {
            let el = this.el;

            if (el) {
                return el;
            }

            if (this.isCss()) {
                tag = tag || 'link';
                el = doc.createElement(tag);
                if (tag === 'link') {
                    el.rel = 'stylesheet';
                    this.prop = 'href';
                } else {
                    this.prop = 'textContent';
                }
                el.type = 'text/css';
            } else {
                el = doc.createElement(tag || 'script');
                el.type = 'text/javascript';
                this.prop = 'src';

                if (this.charset) {
                    el.charset = this.charset;
                }
                if (Boot.hasAsync) {
                    el.async = false;
                }
            }

            return (this.el = el);
        },

        /** URL canónica con el cache buster aplicado (memoizada). */
        getLoadUrl: function () {
            if (!this.loadUrl) {
                let url = Boot.canonicalUrl(this.url);
                this.loadUrl = this.buster
                    ? url + (url.indexOf('?') === -1 ? '?' : '&') + this.buster
                    : url;
            }
            return this.loadUrl;
        },

        fetch: function (req) {
            Boot.fetch(this.getLoadUrl(), req.complete, this, !!req.async);
        },

        /** Procesa la respuesta de una petición XHR síncrona. */
        onContentLoaded: function (response) {
            let status = response.status,
                content = response.content,
                exception = response.exception,
                url = this.getLoadUrl();

            this.loaded = true;

            if ((exception || status === 0) && !_environment.phantom) {
                this.error =
                    //<debug>
                    ("Failed loading synchronously via XHR: '" + url +
                        "'. It's likely that the file is either being loaded from a " +
                        "different domain or from the local file system where cross " +
                        "origin requests are not allowed for security reasons. Try " +
                        "asynchronous loading instead.") ||
                    //</debug>
                    true;
                this.evaluated = true;
            } else if ((status >= 200 && status < 300) || status === 304 ||
                _environment.phantom || (status === 0 && content.length > 0)) {
                // Un JS válido nunca empieza por '<'. Si llega HTML (p. ej. el fallback de
                // index.html de Vite para una ruta inexistente), se marca el error con la URL
                // en lugar de evaluarlo con globalEval.
                if (!this.isCss() && /^\s*</.test(content)) {
                    this.error = "Ext.Boot: se esperaba JavaScript y llegó HTML desde '" + url +
                        "'. La clase no está en el bundle o la ruta de carga es incorrecta.";
                    this.evaluated = true;
                    console.error('[Ext.Boot] ' + this.error);
                } else {
                    this.content = content;
                }
            } else {
                this.error =
                    //<debug>
                    ("Failed loading synchronously via XHR: '" + url +
                        "'. Please verify that the file exists. XHR status code: " +
                        status) ||
                    //</debug>
                    true;
                this.evaluated = true;
            }
        },

        createLoadElement: function (callback) {
            let me = this,
                el = me.getElement();

            me.preserve = true;

            el.onerror = function () {
                me.error = true;
                if (callback) {
                    callback();
                }
            };

            if (Boot.hasReadyState) {
                el.onreadystatechange = function () {
                    if ((this.readyState === 'loaded' || this.readyState === 'complete') && callback) {
                        callback();
                    }
                };
            } else {
                el.onload = callback;
            }

            // En IE la carga empieza al asignar la URL.
            el[me.prop] = me.getLoadUrl();
        },

        onLoadElementReady: function () {
            Boot.getHead().appendChild(this.getElement());
            this.evaluated = true;
        },

        /**
         * Inserta el contenido: CSS como <style> con <base> para resolver URLs relativas;
         * JS mediante evaluación global.
         */
        inject: function (content) {
            let me = this,
                head = Boot.getHead(),
                url = me.url,
                key = me.key,
                base, el, ieMode;

            if (me.isCss()) {
                me.preserve = true;

                base = doc.createElement('base');
                base.href = key.substring(0, key.lastIndexOf('/') + 1);
                if (head.firstChild) {
                    head.insertBefore(base, head.firstChild);
                } else {
                    head.appendChild(base);
                }
                base.href = base.href; // IE necesita reasignar para aplicar el cambio

                if (url) {
                    content += '\n/*# sourceURL=' + key + ' */';
                }

                // El <style> se crea después de fijar la base.
                el = me.getElement('style');
                ieMode = 'styleSheet' in el;

                head.appendChild(base);
                if (ieMode) {
                    head.appendChild(el);
                    el.styleSheet.cssText = content;
                } else {
                    el.textContent = content;
                    head.appendChild(el);
                }
                head.removeChild(base);
            } else {
                // sourceURL permite ver el nombre del archivo y poner breakpoints en el depurador.
                if (url) {
                    content += '\n//# sourceURL=' + key;
                }
                Ext.globalEval(content);
            }

            return me;
        },

        /** Carga por elemento DOM; al terminar marca la Entry como completa. */
        _loadWithElement: function () {
            const me = this;

            me.createLoadElement(function () {
                me.loaded = me.evaluated = me.done = true;
                me.notifyRequests();
            });
            me.evaluateLoadElement();
        },

        // Cross-domain: la evaluación es secuencial, así que no se puede avanzar hasta completar.
        loadCrossDomain: function () {
            this._loadWithElement();
            return false;
        },

        loadElement: function () {
            this._loadWithElement();
            return true;
        },

        loadSync: function () {
            const me = this;

            me.fetch({
                async: false,
                complete: function (response) {
                    me.onContentLoaded(response);
                }
            });
            me.evaluate();
            me.notifyRequests();
        },

        /**
         * Inicia la carga. Devuelve `false` si la petición debe esperar a esta Entry.
         * Estrategias: cross-domain (elemento), IE (readystatechange), elemento y XHR como último recurso.
         */
        load: function (sync) {
            const me = this;

            if (me.loaded) {
                return true;
            }

            // Ya está cargando (secuencial cross-domain): no avanzar hasta que se evalúe.
            if (me.loading) {
                return false;
            }
            me.loading = true;

            if (sync) {
                me.loadSync();
                return true;
            }

            if (me.isCrossDomain()) {
                return me.loadCrossDomain();
            }

            if (!me.isCss() && Boot.hasReadyState) {
                me.createLoadElement(function () {
                    me.loaded = true;
                    me.notifyRequests();
                });
                return true;
            }

            // Algunos WebKit antiguos (PhantomJS) no disparan load en <link>.
            if (Boot.useElements && !(me.isCss() && _environment.phantom)) {
                return me.loadElement();
            }

            me.fetch({
                async: true,
                complete: function (response) {
                    me.onContentLoaded(response);
                    me.notifyRequests();
                }
            });
            return true;
        },

        evaluateContent: function () {
            this.inject(this.content);
            this.content = null;
        },

        evaluateLoadElement: function () {
            Boot.getHead().appendChild(this.getElement());
        },

        evaluate: function () {
            const me = this;

            if (me.evaluated || me.evaluating) {
                return;
            }
            me.evaluating = true;

            if (me.content !== undefined) {
                me.evaluateContent();
            } else if (!me.error) {
                me.evaluateLoadElement();
            }

            me.evaluated = me.done = true;
            me.cleanup();
        },

        /** Limpia el elemento DOM si no se debe conservar (`preserveScripts: false`). */
        cleanup: function () {
            let el = this.el,
                prop;

            if (!el) {
                return;
            }

            if (!this.preserve) {
                this.el = null;
                el.parentNode.removeChild(el);

                for (prop in el) {
                    try {
                        // Poner src a null en IE provocaría una petición a './null'.
                        if (prop !== this.prop) {
                            el[prop] = null;
                        }
                        delete el[prop];
                    } catch (ignore) {
                        // Algunas propiedades no son borrables; se ignoran.
                    }
                }
            }

            // emptyFn no retiene nada en el closure, así que es seguro para evitar fugas de memoria.
            el.onload = el.onerror = el.onreadystatechange = emptyFn;
        },

        notifyRequests: function () {
            let requests = this.requests,
                len = requests.length,
                i;

            for (i = 0; i < len; i++) {
                requests[i].processLoadedEntries();
            }

            if (this.done) {
                this.fireListeners();
            }
        }
    }, listenerMixin);

    // ---------------------------------------------------------------------
    // Ext.Boot (API pública)
    // ---------------------------------------------------------------------

    const Boot = {
        loading: 0,
        loaded: 0,
        apply: _apply,
        env: _environment,
        config: _config,

        /**
         * @cfg {Object} assetConfig
         * Mapa (url -> config) con información de los assets cargados por el Microloader.
         */
        assetConfig: _assetConfig,

        /**
         * Scripts por URL canónica: `true` (o `Entry`) cuando ya están cargados.
         * Entry: { done, el, preserve, requests: [Request, ...] }
         */
        scripts: {},

        /** Script que se está cargando (solo en carga síncrona o secuencial). */
        currentFile: null,
        suspendedQueue: [],
        currentRequest: null,

        // Mientras haya un loadSync activo, las cargas posteriores también son síncronas (p. ej. Ext.require).
        syncMode: false,

        /** Función de depuración (no-op en producción). */
        debug: _debug,

        /** Activa la carga con elementos script/link en lugar de ajax + eval. */
        useElements: true,

        listeners: [],

        Request: Request,
        Entry: Entry,

        allowMultipleBrowsers: false,

        // Valores que se rellenan en init()
        baseUrl: '',
        origin: '',
        hasReadyState: false,
        hasAsync: false,

        browserNames: {
            ie: 'IE',
            firefox: 'Firefox',
            safari: 'Safari',
            chrome: 'Chrome',
            opera: 'Opera',
            dolfin: 'Dolfin',
            edge: 'Edge',
            webosbrowser: 'webOSBrowser',
            chromeMobile: 'ChromeMobile',
            chromeiOS: 'ChromeiOS',
            silk: 'Silk',
            other: 'Other'
        },

        osNames: {
            ios: 'iOS',
            android: 'Android',
            windowsPhone: 'WindowsPhone',
            webos: 'webOS',
            blackberry: 'BlackBerry',
            rimTablet: 'RIMTablet',
            mac: 'MacOS',
            win: 'Windows',
            tizen: 'Tizen',
            linux: 'Linux',
            bada: 'Bada',
            chromeOS: 'ChromeOS',
            other: 'Other'
        },

        browserPrefixes: {
            ie: 'MSIE ',
            edge: 'Edge/',
            firefox: 'Firefox/',
            chrome: 'Chrome/',
            safari: 'Version/',
            opera: 'OPR/',
            dolfin: 'Dolfin/',
            webosbrowser: 'wOSBrowser/',
            chromeMobile: 'CrMo/',
            chromeiOS: 'CriOS/',
            silk: 'Silk/'
        },

        // Orden de prioridad para elegir el navegador "real" (el primero que coincida gana).
        browserPriority: [
            'edge',
            'opera',
            'dolfin',
            'webosbrowser',
            'silk',
            'chromeiOS',
            'chromeMobile',
            'ie',
            'firefox',
            'safari',
            'chrome'
        ],

        osPrefixes: {
            tizen: '(Tizen )',
            ios: 'i(?:Pad|Phone|Pod)(?:.*)CPU(?: iPhone)? OS ',
            android: '(Android |HTC_|Silk/)',
            windowsPhone: 'Windows Phone ',
            blackberry: '(?:BlackBerry|BB)(?:.*)Version\/',
            rimTablet: 'RIM Tablet OS ',
            webos: '(?:webOS|hpwOS)\/',
            bada: 'Bada\/',
            chromeOS: 'CrOS '
        },

        // Respaldo cuando la UA no revela ningún SO conocido.
        fallbackOSPrefixes: {
            windows: 'win',
            mac: 'mac',
            linux: 'linux'
        },

        devicePrefixes: {
            iPhone: 'iPhone',
            iPod: 'iPod',
            iPad: 'iPad'
        },

        maxIEVersion: 12,

        /**
         * Detecta plataforma (navegador, SO, dispositivo, touch, phone/tablet/desktop...)
         * y la guarda en `Ext.platformTags`. Los parámetros de ?platformTags= se aplican
         * antes y después, para que el usuario pueda forzar cualquier tag.
         */
        detectPlatformTags: function () {
            const ua = navigator.userAgent,
                isMobile = /Mobile(\/|\s)/.test(ua),
                platformParams = Boot.loadPlatformsParam(),
                tags = _tags;

            _merge(tags, true, [detectBrowsers(ua), detectOperatingSystems(ua), detectDevices(ua), platformParams]);

            tags.phone = !!((tags.iphone || tags.ipod) ||
                (!tags.silk && (tags.android && (tags.android < 3 || isMobile))) ||
                (tags.blackberry && isMobile) ||
                tags.windowsphone);

            tags.tablet = !!(!tags.phone && (
                tags.ipad ||
                tags.android ||
                tags.silk ||
                tags.rimtablet ||
                (tags.ie10 && /; Touch/.test(ua))
            ));

            // Touch: evento touchend, maxTouchPoints (Pointer Events) o msMaxTouchPoints (IE10).
            tags.touch = isEventSupported('touchend') ||
                navigator.maxTouchPoints ||
                navigator.msMaxTouchPoints;

            tags.desktop = !tags.phone && !tags.tablet;
            tags.cordova = tags.phonegap = !!(window.PhoneGap || window.Cordova || window.cordova);
            tags.webview = /(iPhone|iPod|iPad).*AppleWebKit(?!.*Safari)(?!.*FBAN)/i.test(ua);
            tags.androidstock = (tags.android <= 4.3) && (tags.safari || tags.silk);

            // Segunda pasada: permite sobrescribir los tags calculados (desktop, touch, tablet...).
            _merge(tags, true, [platformParams]);
        },

        /**
         * Lee `?platformTags=name:state,name:state,...` de la URL. Cada tag vale `true` si no se indica estado.
         * Ejemplo: `?platformTags=isTablet,isPhone:false,isDesktop:0,iOS:1`
         * @returns {Object} tags indicados en la query string
         */
        loadPlatformsParam: function () {
            let params = {},
                platforms = {},
                pairs = window.location.search.substr(1).split('&'),
                i, pair, list, item, name, enabled;

            for (i = 0; i < pairs.length; i++) {
                pair = pairs[i].split('=');
                params[pair[0]] = pair[1];
            }

            if (params.platformTags) {
                list = params.platformTags.split(',');
                for (i = 0; i < list.length; i++) {
                    item = list[i].split(':');
                    name = item[0];
                    enabled = true;

                    if (item.length > 1) {
                        enabled = item[1];
                        if (enabled === 'false' || enabled === '0') {
                            enabled = false;
                        }
                    }
                    platforms[name] = enabled;
                }
            }

            return platforms;
        },

        /**
         * Indica si el contexto cumple `platform` (algún tag de la lista debe estar activo)
         * y no cumple ninguno de `excludes`. Sin `platform` incluye todo salvo `excludes`.
         */
        filterPlatform: function (platform, excludes) {
            platform = _emptyArray.concat(platform || _emptyArray);
            excludes = _emptyArray.concat(excludes || _emptyArray);

            let plen = platform.length,
                elen = excludes.length,
                include = (!plen && elen),
                i;

            for (i = 0; i < plen && !include; i++) {
                include = !!_tags[platform[i]];
            }

            for (i = 0; i < elen && include; i++) {
                include = !_tags[excludes[i]];
            }

            return include;
        },

        /**
         * Localiza la base del framework a partir de ext(-xxx).js, fija el origen,
         * detecta la plataforma y expone Ext.filterPlatform.
         */
        init: function () {
            let scripts = doc.getElementsByTagName('script'),
                versionRe = /\/ext(\-[a-z\-]+)?\.js$/,
                baseUrl = null,
                script, src, i;

            for (i = 0; i < scripts.length && !baseUrl; i++) {
                src = scripts[i].src;
                if (src && versionRe.test(src)) {
                    baseUrl = src;
                    Boot.hasReadyState = 'readyState' in scripts[i];
                    Boot.hasAsync = ('async' in scripts[i]) || !Boot.hasReadyState;
                }
            }

            // Sin ext.js, se toma el último script de la página.
            if (!baseUrl) {
                script = scripts[scripts.length - 1];
                baseUrl = script.src;
                Boot.hasReadyState = ('readyState' in script);
                Boot.hasAsync = ('async' in script) || !Boot.hasReadyState;
            }

            Boot.baseUrl = baseUrl.substring(0, baseUrl.lastIndexOf('/') + 1);

            Boot.origin = window.location.origin ||
                window.location.protocol + '//' + window.location.hostname +
                (window.location.port ? ':' + window.location.port : '');

            Boot.detectPlatformTags();
            Ext.filterPlatform = Boot.filterPlatform;
        },

        /**
         * URL canónica: resuelve relativas y quita el parámetro del cache buster (`_dc`).
         *   http://foo.com/a/../b/Thing.js?_dc=123&x=1  ->  http://foo.com/b/Thing.js?x=1
         * @private
         */
        canonicalUrl: function (url) {
            resolverEl.href = url;

            let ret = resolverEl.href,
                dc = _config.disableCachingParam,
                re;

            if (!dc || ret.indexOf(dc + '=') === -1) {
                return ret;
            }

            // Captura el separador previo (? o &) y el resto: si hay más parámetros, se conserva el separador.
            re = new RegExp('([?&])' + _escapeRe(dc) + '=[^&]*(&?)');
            return ret.replace(re, function (match, sep, tail) {
                return tail ? sep : '';
            });
        },

        /**
         * @param {String} [name] Nombre del tag de configuración. Sin nombre devuelve toda la config.
         * @return {Object}
         */
        getConfig: function (name) {
            return name ? Boot.config[name] : Boot.config;
        },

        /**
         * @param {String|Object} name Nombre de la opción, o un objeto con varias opciones.
         * @param {Object} [value]
         * @return {Ext.Boot}
         */
        setConfig: function (name, value) {
            if (typeof name === 'string') {
                Boot.config[name] = value;
            } else {
                for (const key in name) {
                    Boot.setConfig(key, name[key]);
                }
            }
            return Boot;
        },

        getHead: function () {
            return Boot.docHead || (Boot.docHead = doc.head || doc.getElementsByTagName('head')[0]);
        },

        create: function (url, key, cfg) {
            const config = cfg || {};
            config.url = url;
            config.key = key;
            return (Boot.scripts[key] = new Entry(config));
        },

        getEntry: function (url, cfg) {
            let key = Boot.canonicalUrl(url);
            return Boot.scripts[key] || Boot.create(url, key, cfg);
        },

        /** Registra contenido ya disponible (CSS o JS) como si se hubiera cargado. */
        registerContent: function (url, type, content) {
            return Boot.getEntry(url, {
                content: content,
                loaded: true,
                css: type === 'css'
            });
        },

        processRequest: function (request, sync) {
            request.loadEntries(sync);
        },

        /** Carga asíncrona. Si ya hay una petición en curso, la encola. */
        load: function (request) {
            request = new Request(request);

            if (request.sync || Boot.syncMode) {
                return Boot.loadSync(request);
            }

            if (Boot.currentRequest) {
                // Fijar las Entry ahora sincroniza el estado con las peticiones en curso.
                request.getEntries();
                Boot.suspendedQueue.push(request);
            } else {
                Boot.currentRequest = request;
                Boot.processRequest(request, false);
            }
            return Boot;
        },

        /** Carga síncrona. Mientras dure, las cargas anidadas también serán síncronas. */
        loadSync: function (request) {
            request = new Request(request);

            Boot.syncMode++;
            Boot.processRequest(request, true);
            Boot.syncMode--;
            return Boot;
        },

        loadBasePrefix: function (request) {
            request = new Request(request);
            request.prependBaseUrl = true;
            return Boot.load(request);
        },

        loadSyncBasePrefix: function (request) {
            request = new Request(request);
            request.prependBaseUrl = true;
            return Boot.loadSync(request);
        },

        /** Llamado por Request al terminar. Lanza la siguiente petición encolada, si la hay. */
        requestComplete: function (request) {
            let next;

            if (Boot.currentRequest === request) {
                Boot.currentRequest = null;

                while (Boot.suspendedQueue.length > 0) {
                    next = Boot.suspendedQueue.shift();
                    if (!next.done) {
                        Boot.load(next);
                        break;
                    }
                }
            }

            if (!Boot.currentRequest && Boot.suspendedQueue.length === 0) {
                Boot.fireListeners();
            }
        },

        /**
         * Devuelve `true` cuando NO hay cargas en curso. El nombre es contraintuitivo, pero se mantiene
         * por compatibilidad con el contrato original.
         */
        isLoading: function () {
            return !Boot.currentRequest && Boot.suspendedQueue.length === 0;
        },

        fireListeners: function () {
            let listener;
            while (Boot.isLoading() && (listener = Boot.listeners.shift())) {
                listener();
            }
        },

        /** Ejecuta `listener` cuando no haya cargas pendientes (ahora o al terminar). */
        onBootReady: function (listener) {
            if (Boot.isLoading()) {
                listener();
            } else {
                Boot.listeners.push(listener);
            }
        },

        /** Helper de Ext.Loader para expandir los 'uses' de las clases. */
        getPathsFromIndexes: function (indexMap, loadOrder) {
            return Request.prototype.getPathsFromIndexes(indexMap, loadOrder);
        },

        createLoadOrderMap: function (loadOrder) {
            return Request.prototype.createLoadOrderMap(loadOrder);
        },

        /**
         * XHR de bajo nivel. Si `complete` existe, se llama con `{content, status, exception}`.
         * En modo síncrono devuelve ese mismo objeto.
         */
        fetch: function (url, complete, scope, async) {
            async = (async === undefined) ? !!complete : async;

            let xhr = new XMLHttpRequest(),
                exception = false,
                result,
                onReadyStateChange = function () {
                    let status;

                    if (xhr && xhr.readyState === 4) {
                        status = xhr.status;
                        if (status === 1223) {
                            status = 204; // IE convierte 204 en 1223
                        } else if (status === 0 && isLocalProtocol()) {
                            status = 200;
                        }

                        result = {
                            content: xhr.responseText,
                            status: status,
                            exception: exception
                        };

                        if (complete) {
                            complete.call(scope, result);
                        }
                        xhr = null;
                    }
                };

            if (async) {
                xhr.onreadystatechange = onReadyStateChange;
            }

            try {
                xhr.open('GET', url, async);
                xhr.send(null);
            } catch (err) {
                exception = err;
                onReadyStateChange();
                return result;
            }

            if (!async) {
                onReadyStateChange();
            }

            return result;
        },

        notifyAll: function (entry) {
            entry.notifyRequests();
        }
    };

    Boot.init();
    return Boot;

    // Se evalúa en el scope global para que los compresores puedan procesar el cuerpo de la función.
}(function () {}));

/**
 * Evalúa código sin acceso a variables locales (scope global).
 * @param {String} code
 * @private
 * @method
 * @member Ext
 */
Ext.globalEval = Ext.globalEval || (this.execScript
    ? function (code) { execScript(code); }
    : function ($$code) { eval.call(window, $$code); });

//<feature legacyBrowser>
/*
 * Solo IE8 y los modos Quirks carecen de Function.prototype.bind. Se añade un polyfill.
 */
if (!Function.prototype.bind) {
    (function () {
        const slice = Array.prototype.slice,
            bind = function (thisArg) {
                const args = slice.call(arguments, 1),
                    method = this;

                // Caso habitual (sin argumentos parciales): evita concat/slice en cada llamada.
                if (args.length) {
                    return function () {
                        const t = arguments;
                        return method.apply(thisArg, t.length ? args.concat(slice.call(t)) : args);
                    };
                }
                return function () {
                    return method.apply(thisArg, arguments);
                };
            };

        Function.prototype.bind = bind;
        bind.$extjs = true; // permite detectar este polyfill
    }());
}
//</feature>

//</editor-fold>

/**
 * Define la ruta de un pool de recursos (o varios a la vez con un objeto).
 * @param {String|Object} poolName
 * @param {String} [path]
 */
Ext.setResourcePath = function (poolName, path) {
    const manifest = Ext.manifest || (Ext.manifest = {}),
        paths = manifest.resources || (manifest.resources = {});

    if (typeof poolName !== 'string') {
        Ext.apply(paths, poolName);
    } else {
        paths[poolName] = path;
    }
    manifest.resources = paths;
};

/**
 * Construye la ruta de un recurso: `[pool o path.path, packageName, path]` unidos por '/'.
 * @param {String|Object} path Ruta, o un objeto `{path, pool, packageName}`.
 * @param {String} [poolName]
 * @param {String} [packageName]
 * @returns {String}
 */
Ext.getResourcePath = function (path, poolName, packageName) {
    if (typeof path !== 'string') {
        poolName = path.pool;
        packageName = path.packageName;
        path = path.path;
    }

    let paths = (Ext.manifest && Ext.manifest.resources) || {},
        poolPath = paths[poolName],
        output = [];

    if (poolPath == null) {
        poolPath = paths.path;
        if (poolPath == null) {
            poolPath = 'resources';
        }
    }

    if (poolPath) {
        output.push(poolPath);
    }
    if (packageName) {
        output.push(packageName);
    }
    output.push(path);

    return output.join('/');
};
