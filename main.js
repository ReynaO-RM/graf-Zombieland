import * as THREE from 'three';
import Stats from 'three/addons/libs/stats.module.js';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { PointerLockControls } from 'three/addons/controls/PointerLockControls.js';
import { FBXLoader } from 'three/addons/loaders/FBXLoader.js';
import { GUI } from 'three/addons/libs/lil-gui.module.min.js';
import { RGBELoader } from 'three/addons/loaders/RGBELoader.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

// -----------------------------
// Variables globales (escena)
// -----------------------------
let camara, escenario, renderizador, cronometro, controles, pointerLockControls;
let luzDireccional, luzHemisferica; // las definimos globales para el GUI
const teclado = {};
const velocidadMovimiento = 105; // base (puedes ajustar)
const objetosColisionables = [];
const boundingBoxesColisionables = [];
const boundingSpheresColisionables = [];
const estadisticas = new Stats();

// optimización: límite de árboles por defecto
let NUM_ARBOLES = 80; // reducido para mejorar rendimiento

// Desactivar scroll en la página (sin barras de desplazamiento)
document.documentElement.style.overflow = 'hidden';
document.body.style.overflow = 'hidden';
// prevenir desplazamiento táctil (opcional)
window.addEventListener('touchmove', (e) => { e.preventDefault(); }, { passive: false });

// -----------------------------
// Clase Player (encapsula personaje)
// -----------------------------
class Player {
    constructor(name, startPos = new THREE.Vector3(), scale = 1) {
        this.name = name;
        this.model = null;
        this.mixer = null;
        this.actions = {};         // mapa de animaciones
        this.activeAction = null;
        this.position = startPos.clone();
        this.scale = scale;
        this.loaded = false;
        this.alive = true;
        this.isDead = false;       // <-- CORRECCIÓN: flag explícito para detener entradas
        this._dancing = false;     // flag si está bailando (zombie)
        this._bbox = null;         // cache de bounding box local
        this._bsphere = null;      // cache de bounding sphere local
        this.startPosition = startPos.clone();
        this.startRotation = new THREE.Euler();
    }

    // configurar modelo + mixer
    setModelAndMixer(obj) {
        this.model = obj;
        this.model.position.copy(this.position);
        this.model.scale.set(this.scale, this.scale, this.scale);
        this.model.traverse(child => {
            if (child.isMesh) {
                // Guardamos color original (por si hay que restaurarlo)
                if (!child.material.userData) child.material.userData = {};
                if (child.material && child.material.color) child.material.userData.origColor = child.material.color.getHex();
                child.castShadow = true;
                child.receiveShadow = true;
                // permitir frustum culling por defecto (ayuda rendimiento)
                child.frustumCulled = true;
            }
        });
        this.mixer = new THREE.AnimationMixer(this.model);
        this.loaded = true;
        // crear bounding box/sphere caches
        this._bbox = new THREE.Box3().setFromObject(this.model);
        this._bsphere = this._bbox.getBoundingSphere(new THREE.Sphere());

        // almacenar transformaciones iniciales reales (después de que el modelo se posicione)
        this.startPosition = this.model.position.clone();
        this.startRotation = this.model.rotation.clone();
    }

    // reproducir animación por nombre (con fade y validaciones)
    playActionByName(name, fade = 0.25) {
        const action = this.actions[name];
        if (!action) return;
        if (this.activeAction === action) return;
        if (this.activeAction) {
            try { this.activeAction.fadeOut(fade); } catch(e) {}
        }
        this.activeAction = action;
        try {
            action.enabled = true;
            action.reset();
            action.setEffectiveTimeScale(1);
            action.setEffectiveWeight(1);
            action.fadeIn(fade).play();
        } catch(e) { console.warn('playAction error', e); }
    }

    // detener todas las acciones (uso en reinicio si es necesario)
    stopAllActions() {
        for (const k in this.actions) {
            try { this.actions[k].stop(); } catch(e) {}
        }
        this.activeAction = null;
    }

    // distancia entre centros (útil para colisión rápida)
    distanceTo(other) {
        if (!this.model || !other.model) return Infinity;
        return this.model.position.distanceTo(other.model.position);
    }

    // restaurar color original (cuando reiniciamos)
    restoreOriginalColor() {
        if (!this.model) return;
        this.model.traverse(child => {
            if (child.isMesh && child.material && child.material.userData && child.material.userData.origColor) {
                child.material.color.setHex(child.material.userData.origColor);
            }
        });
    }

    // actualizar cache de bounding boxes (llamar solo cuando haya movimiento significativo)
    updateCollisionBounds() {
        if (!this.model) return;
        if (!this._bbox) this._bbox = new THREE.Box3().setFromObject(this.model);
        else this._bbox.setFromObject(this.model);
        if (!this._bsphere) this._bsphere = this._bbox.getBoundingSphere(new THREE.Sphere());
        else this._bbox.getBoundingSphere(this._bsphere);
    }
}

// Crear instancias para zombie y survivor (posiciones iniciales)
const players = {
    zombie: new Player('zombie', new THREE.Vector3(0,0,0), 1.0),
    survivor: new Player('survivor', new THREE.Vector3(240,0,0), 1.0)
};

let reinicioTimeoutId = null;
let camaraInicial = { position: null, target: null }; // almacenará estado de cámara para reinicio
let restartLerp = null; // para interpolar cámara visualmente al reiniciar

// overlay visual de reinicio (DOM)
const reinicioOverlay = document.createElement('div');
reinicioOverlay.id = 'reinicioOverlay';
reinicioOverlay.style.position = 'fixed';
reinicioOverlay.style.top = '50%';
reinicioOverlay.style.left = '50%';
reinicioOverlay.style.transform = 'translate(-50%, -50%)';
reinicioOverlay.style.padding = '18px 26px';
reinicioOverlay.style.background = 'rgba(0,0,0,0.75)';
reinicioOverlay.style.color = '#fff';
reinicioOverlay.style.fontFamily = 'Arial, sans-serif';
reinicioOverlay.style.fontSize = '20px';
reinicioOverlay.style.borderRadius = '8px';
reinicioOverlay.style.display = 'none';
reinicioOverlay.style.zIndex = '2000';
reinicioOverlay.innerText = 'Reiniciando...';
document.body.appendChild(reinicioOverlay);

// Iniciar escena y loop
iniciarEscenario();
animarEscena();

// -----------------------------
// Inicialización de la escena
// (Se conserva tu iluminación, niebla, GUI y demás)
// -----------------------------
function iniciarEscenario() {
    // contenedor principal
    const contenedor = document.createElement('div');
    document.body.appendChild(contenedor);

    // footer con controles y créditos (copiado/adaptado de tu original)
    const footer = document.createElement('div');
    footer.style.position = 'fixed';
    footer.style.bottom = '0';
    footer.style.left = '0';
    footer.style.width = '100%';
    footer.style.backgroundColor = 'rgba(0, 0, 0, 0.7)';
    footer.style.color = 'white';
    footer.style.padding = '10px';
    footer.style.textAlign = 'center';
    footer.style.fontFamily = 'Arial';
    footer.style.zIndex = '1000';

    const title = document.createElement('h1');
    title.textContent = 'Zombieland';
    title.style.color = 'white';
    title.style.margin = '5px 0';
    title.style.fontWeight = 'bold';

    const credits = document.createElement('div');
    credits.innerHTML = `
        <p style="margin: 5px 0; font-weight: bold;">
            Equipo: Contreras Torres Ashley Arumy (24200085) - Jurado Torres Juan (24200092) - Rodríguez Morales Reyna Olivia (24200098)
        </p>
    `;

    const controlsInfo = document.createElement('div');
    controlsInfo.innerHTML = `
        <p style="margin: 5px 0;"><strong>Controles:</strong></p>
        <p style="margin: 3px 0;">Zombie: W A S D + Shift = Correr</p>
        <p style="margin: 3px 0;">Survivor: Flechas + Ctrl = Correr</p>
        <p style="margin: 3px 0;">(Colisión -> zombie baila, survivor muere)</p>
    `;

    footer.appendChild(title);
    footer.appendChild(credits);
    footer.appendChild(controlsInfo);
    document.body.appendChild(footer);

    // cámara (vista general — no sigue a ningún jugador)
    camara = new THREE.PerspectiveCamera(50, window.innerWidth / window.innerHeight, 1, 2000);
    camara.position.set(0, 300, 350);
    camara.screenSpacePanning = false;
    camaraInicial.position = camara.position.clone();

    // escena y niebla (igual que tu configuración original)
    escenario = new THREE.Scene();
    escenario.fog = new THREE.Fog(0xd3d3d3, 50, 1500);

    // luces (mantener configuración)
    luzHemisferica = new THREE.HemisphereLight(0x199e3b, 0x199e3b); // variable global definida arriba
    luzHemisferica.position.set(0, 300, 0);
    escenario.add(luzHemisferica);

    luzDireccional = new THREE.DirectionalLight(0xffffff); // variable global definida arriba
    luzDireccional.position.set(200, 300, 100);
    luzDireccional.castShadow = true;
    luzDireccional.shadow.camera.top = 280;
    luzDireccional.shadow.camera.bottom = -100;
    luzDireccional.shadow.camera.left = -120;
    luzDireccional.shadow.camera.right = 120;
    escenario.add(luzDireccional);

    // -------------------------
    // SUELO AMPLIADO (8000x8000)
    // -------------------------
    const loaderTex = new THREE.TextureLoader();
    const texturaColor = loaderTex.load('Models/background/textures/coast_sand_rocks_02_diff_4k.jpg');
    const texturaNormal = loaderTex.load('Models/background/textures/coast_sand_rocks_02_nor_gl_4k.jpg');
    const texturaRugosidad = loaderTex.load('Models/background/textures/coast_sand_rocks_02_rough_4k.jpg');

    const geometriaSuelo = new THREE.PlaneGeometry(8000, 8000, 64, 64); // más grande
    geometriaSuelo.setAttribute('uv2', new THREE.BufferAttribute(geometriaSuelo.attributes.uv.array, 2));

    const materialSuelo = new THREE.MeshStandardMaterial({
        map: texturaColor,
        normalMap: texturaNormal,
        roughnessMap: texturaRugosidad,
        roughness: 0.5,
    });

    const suelo = new THREE.Mesh(geometriaSuelo, materialSuelo);
    suelo.rotation.x = -Math.PI / 2;
    suelo.receiveShadow = true;

    // repetir texturas más veces para que no se vea estirada
    [texturaColor, texturaNormal, texturaRugosidad].forEach(tex => {
        tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
        tex.repeat.set(16, 16);
        tex.anisotropy = Math.min(16, renderizador ? renderizador.capabilities.getMaxAnisotropy() : 1);
    });

    escenario.add(suelo);

    // PointerLock (si lo usas)
    pointerLockControls = new PointerLockControls(camara, document.body);
    escenario.add(pointerLockControls.getObject());

    const cargadorFBX = new FBXLoader();

    // -------------------------
    // CARGA DEL ZOMBIE (mesh + anims)
    // -------------------------
    cargadorFBX.load('Models/fbx/Zombie Idle.fbx', function (objeto) {
        // asignar modelo y mixer
        players.zombie.setModelAndMixer(objeto);
        escenario.add(players.zombie.model);

        // si el fbx base trae anims, usamos la primera como idle
        if (objeto.animations && objeto.animations[0]) {
            players.zombie.actions.idle = players.zombie.mixer.clipAction(objeto.animations[0])
            players.zombie.actions.idle.play();
            players.zombie.activeAction = players.zombie.actions.idle;
        }

        // cargar animaciones adicionales con ajustes de loop/clip
        cargadorFBX.load('Models/fbx/Zombie Walk.fbx', (a) => {
            const act = players.zombie.mixer.clipAction(a.animations[0]);
            act.setLoop(THREE.LoopRepeat);
            players.zombie.actions.walk = act;
        });
        cargadorFBX.load('Models/fbx/Zombie Run.fbx', (a) => {
            const act = players.zombie.mixer.clipAction(a.animations[0]);
            act.setLoop(THREE.LoopRepeat);
            players.zombie.actions.run = act;
        });
        cargadorFBX.load('Models/fbx/Zombie Attack.fbx', (a) => {
            const act = players.zombie.mixer.clipAction(a.animations[0]);
            act.setLoop(THREE.LoopOnce);
            act.clampWhenFinished = true;
            players.zombie.actions.attack = act;
        });
        // animación de baile (una sola vez)
        cargadorFBX.load('Models/fbx/Thriller Part 2.fbx', (a) => {
            const act = players.zombie.mixer.clipAction(a.animations[0]);
            act.setLoop(THREE.LoopOnce);
            act.clampWhenFinished = true;
            // Remove position tracks to prevent root motion during dance
            const clip = act._clip;
            clip.tracks = clip.tracks.filter(track => !track.name.includes('.position'));
            players.zombie.actions.dance = act;
        });

        // después de cargar zombie, crear objetos y árboles (para asegurar orden de carga)
        crearObjetosUnicos([
            'Models/fbx/source/Barrel.fbx',
            'Models/fbx/source/Camping.fbx',
            'Models/fbx/source/cottage_fbx.fbx',
            'Models/fbx/source/Trunk.fbx',
        ], escenario, objetosColisionables);

        crearArbolesGLTF(NUM_ARBOLES, escenario); // cantidad ajustada

        // listeners teclado (se añaden después de la carga para evitar inputs prematuros)
        window.addEventListener('keydown', manejarTeclaPresionada);
        window.addEventListener('keyup', manejarTeclaSoltada);
    }, undefined, (e) => {
        console.error('Error cargando Zombie Idle.fbx', e);
    });

    // -------------------------
    // CARGA DEL SURVIVOR
    // -------------------------
    cargadorFBX.load('Models/fbx/Idle.fbx', function (base) {
        base.scale.set(0.015, 0.015, 0.015);
        base.position.set(0, 0, 0);

        const bbox = new THREE.Box3().setFromObject(base);
        const size = new THREE.Vector3();
        bbox.getSize(size);

        const dirHelper = new THREE.Vector3(0, 0, -1);
        dirHelper.applyQuaternion(base.quaternion);

        if (Math.abs(dirHelper.x) > Math.abs(dirHelper.z)) {
            const signo = dirHelper.x > 0 ? -1 : 1;
            base.rotation.y = signo * Math.PI / 2;
            console.log(`🧍‍♂️ Survivor: eje frontal corregido (${signo > 0 ? '+X' : '-X'} → -Z)`);
        } else if (dirHelper.z > 0) {
            base.rotation.y = Math.PI;
            console.log('🧍‍♂️ Survivor: eje frontal invertido (+Z → -Z)');
        } else {
            console.log('🧍‍♂️ Survivor: eje frontal correcto (-Z)');
        }
        base.traverse(child => {
            if (child.isMesh) {
                child.castShadow = true;
                child.receiveShadow = true;
            }
        });
        players.survivor.setModelAndMixer(base);
        escenario.add(players.survivor.model);

        // Idle base
        if (base.animations && base.animations[0]) {
            players.survivor.actions.idle = players.survivor.mixer.clipAction(base.animations[0]);
            players.survivor.actions.idle.play();
            players.survivor.activeAction = players.survivor.actions.idle;
        }


        cargadorFBX.load('Models/fbx/Start Walking.fbx', (a) => {
            const act = players.survivor.mixer.clipAction(a.animations[0]);
            act.setLoop(THREE.LoopRepeat);
            players.survivor.actions.walk = act;
        }, undefined, (e) => console.warn('Walk not loaded', e));

        cargadorFBX.load('Models/fbx/Run.fbx', (a) => {
            const act = players.survivor.mixer.clipAction(a.animations[0]);
            act.setLoop(THREE.LoopRepeat);
            players.survivor.actions.run = act;
        }, undefined, (e) => console.warn('Run not loaded', e));

        // clip de muerte
        cargadorFBX.load('Models/fbx/Dying Backwards.fbx', (a) => {
            const act = players.survivor.mixer.clipAction(a.animations[0]);
            act.setLoop(THREE.LoopOnce);
            act.clampWhenFinished = true;
            // Remove position tracks to prevent root motion during death
            const clip = act._clip;
            clip.tracks = clip.tracks.filter(track => !track.name.includes('.position'));
            players.survivor.actions.die = act;
        }, undefined, (e) => console.warn('Dying Backwards not loaded', e));
    }, undefined, (e) => {
        console.warn('No se pudo cargar Idle.fbx como base del survivor:', e);
    });

    // -------------------------
    // Renderizador, HDR, controles y GUI (manteniendo tu configuración)
    // -------------------------
    renderizador = new THREE.WebGLRenderer({ antialias: true });
    renderizador.setPixelRatio(window.devicePixelRatio);
    renderizador.setSize(window.innerWidth, window.innerHeight);
    renderizador.shadowMap.enabled = true;
    contenedor.appendChild(renderizador.domElement);

    // establecer fondo HDR (si el HDR existe)
    establecerFondoCieloHDR('Models/background/preller_drive_4k.hdr');

    controles = new OrbitControls(camara, renderizador.domElement);
    controles.target.set(0, 100, 0);
    controles.update();
    camaraInicial.target = controles.target.clone();

    window.addEventListener('resize', ajustarVentana);

    cronometro = new THREE.Clock();
    contenedor.appendChild(estadisticas.dom);

    // -------------------------
    // GUI: "Ajustes de Ambiente" y tu bloque nocturno por defecto
    // -------------------------
    const gui = new GUI({ 
        width: 300,
        title: 'Ajustes de Ambiente',
        closeOnTop: true
    });

    // Estilo de la GUI
    gui.domElement.style.position = 'absolute';
    gui.domElement.style.right = '10px';
    gui.domElement.style.top = '10px';

    // --- Aplicar configuración nocturna por defecto ---
    luzDireccional.intensity = 3.5; // luz baja, tipo luna
    luzDireccional.color.set(0xffd38b); // tono cálido
    luzHemisferica.intensity = 1.4; // tenue luz ambiental
    luzHemisferica.color.set(0x332b1c); // color tenue

    // Fondo y niebla del escenario
    escenario.background = new THREE.Color(0x1a1410); // cielo oscuro
    escenario.fog.color.set(0x2a1f16); // niebla azul-gris nocturna
    escenario.fog.near = 150;
    escenario.fog.far = 1800;

    // 🌞 Iluminación (carpeta GUI)
    const carpetaLuz = gui.addFolder('🌞 Iluminación');
    carpetaLuz.add(luzDireccional, 'intensity', 0, 5, 0.1)
        .name('Luz Solar')
        .onChange(val => {
            luzDireccional.intensity = val;
            luzDireccional.visible = val > 0;
        });

    carpetaLuz.add(luzHemisferica, 'intensity', 0, 3, 0.1)
        .name('Luz Ambiente')
        .onChange(val => {
            luzHemisferica.intensity = val;
            luzHemisferica.visible = val > 0;
        });

    carpetaLuz.addColor({ color: luzDireccional.color.getHex() }, 'color')
        .name('Color Solar')
        .onChange(val => luzDireccional.color.setHex(val));

    // 🌫️ Atmósfera
    const carpetaNiebla = gui.addFolder('🌫️ Atmósfera');
    carpetaNiebla.add(escenario.fog, 'near', 10, 500, 1).name('Inicio Niebla');
    carpetaNiebla.add(escenario.fog, 'far', 500, 3000, 10).name('Fin Niebla');
    carpetaNiebla.addColor({ color: escenario.fog.color.getHex() }, 'color')
        .name('Color Niebla')
        .onChange(val => escenario.fog.color.setHex(val));

    // ⚙️ Extras
    const extras = gui.addFolder('⚙️ Extras');

    // Botón para resetear a valores nocturnos (tal y como pediste)
    extras.add({
        Resetear: () => {
            luzDireccional.intensity = 3.5;
            luzDireccional.color.set(0xffd38b);
            luzHemisferica.intensity = 1.4;
            luzHemisferica.color.set(0x332b1c);
            escenario.fog.color.set(0x2a1f16);
            escenario.fog.near = 150;
            escenario.fog.far = 1800;
            escenario.background = new THREE.Color(0x1a1410);
            gui.updateDisplay();
        }
    }, 'Resetear').name('🔁 Restablecer Noche');

    carpetaLuz.open();
    carpetaNiebla.open();
    extras.close();
}

// -----------------------------
// Cargar HDR y preparar envMap
// -----------------------------
function establecerFondoCieloHDR(hdrRuta) {
    const rgbeLoader = new RGBELoader();
    const pmremGenerator = new THREE.PMREMGenerator(renderizador);
    pmremGenerator.compileEquirectangularShader();

    rgbeLoader.load(hdrRuta, function (texture) {
        const envMap = pmremGenerator.fromEquirectangular(texture).texture;
        escenario.environment = envMap;
        escenario.background = envMap;
        texture.dispose();
        pmremGenerator.dispose();
    }, undefined, (e) => {
        console.warn('No se pudo cargar HDR:', e);
    });
}

// -----------------------------
// Crear objetos únicos en posiciones separadas
// -----------------------------
function crearObjetosUnicos(rutasModelos, escenario, objetosColisionables) {
    const cargadorFBX = new FBXLoader();

    // posiciones amplias y separadas para evitar amontonamiento
    const posiciones = [
        new THREE.Vector3(-1500, 0, -1000),
        new THREE.Vector3(1200, 0, 800),
        new THREE.Vector3(0, 0, -1800),
        new THREE.Vector3(2000, 0, -500),
        new THREE.Vector3(-1900, 0, 1200)
    ];

    rutasModelos.forEach((ruta, index) => {
        cargadorFBX.load(ruta, function (objeto) {
            objeto.scale.set(1, 1, 1);
            const posicion = posiciones[index % posiciones.length];
            objeto.position.copy(posicion);
            if (index === 3) objeto.rotation.y = Math.PI / 2;
            if (index === 4) objeto.rotation.y = -Math.PI / 2;
            objeto.traverse(function (child) {
                if (child.isMesh) {
                    child.castShadow = true;
                    child.receiveShadow = true;
                    child.frustumCulled = true;
                }
            });
            escenario.add(objeto);
            objetosColisionables.push(objeto);
            // calcular bounding box y bounding sphere una vez (objetos estáticos)
            const box = new THREE.Box3().setFromObject(objeto);
            boundingBoxesColisionables.push(box);
            boundingSpheresColisionables.push(box.getBoundingSphere(new THREE.Sphere()));
        }, undefined, (e) => console.warn('Error cargando objeto', ruta, e));
    });
}

// -----------------------------
// Crear árboles dispersos sobre todo el mapa (rango -4000..4000)
// -----------------------------
function crearArbolesGLTF(cantidad, escenario) {
    const loader = new GLTFLoader();

    loader.load('Models/fbx/source/Tree.glb', function(gltf) {
        const arbolBase = gltf.scene;
        arbolBase.traverse(child => {
            if (child.isMesh) {
                child.castShadow = true;
                child.receiveShadow = true;
                child.frustumCulled = true;
            }
        });

        const escalaBase = 500;
        arbolBase.scale.set(escalaBase, escalaBase, escalaBase);

        for (let i = 0; i < cantidad; i++) {
            const arbol = arbolBase.clone();
            const x = (Math.random() - 0.5) * 8000; // -4000 .. 4000
            const z = (Math.random() - 0.5) * 8000;
            arbol.position.set(x, 0, z);
            arbol.rotation.y = Math.random() * Math.PI * 2;
            arbol.scale.setScalar(escalaBase * (0.8 + Math.random() * 0.4));
            escenario.add(arbol);
            objetosColisionables.push(arbol);
            // precomputar bounding boxes y spheres (estáticos)
            const box = new THREE.Box3().setFromObject(arbol);
            boundingBoxesColisionables.push(box);
            boundingSpheresColisionables.push(box.getBoundingSphere(new THREE.Sphere()));
        }

    }, undefined, error => {
        console.error("Error cargando árbol:", error);
    });
}

// -----------------------------
// Ventana / utilidades
// -----------------------------
function ajustarVentana() {
    camara.aspect = window.innerWidth / window.innerHeight;
    camara.updateProjectionMatrix();
    renderizador.setSize(window.innerWidth, window.innerHeight);
}

function manejarTeclaPresionada(evento) {
    teclado[evento.key.toLowerCase()] = true;
}

function manejarTeclaSoltada(evento) {
    teclado[evento.key.toLowerCase()] = false;
}

// -----------------------------
// Reinicio del juego (restaurar todo al estado inicial)
// - Incluye restaurar cámara a su posición inicial con interpolación visual
// -----------------------------
function scheduleRestart(ms = 3000) {
    if (reinicioTimeoutId) return;
    // mostrar overlay visual inmediato
    reinicioOverlay.style.display = 'block';
    reinicioTimeoutId = setTimeout(() => {
        reiniciarJuego();
        reinicioTimeoutId = null;
    }, ms);
}

function reiniciarJuego() {
    const z = players.zombie;
    const s = players.survivor;

    // restablecer flags
    s.alive = true;
    s.isDead = false; // <-- CORRECCIÓN
    z.alive = true;
    z._dancing = false;

    // posiciones iniciales
    if (z.model) {
        z.model.position.copy(z.startPosition);
        z.model.rotation.copy(z.startRotation);
        z.updateCollisionBounds();
        z.restoreOriginalColor();
        if (z.actions && z.actions.idle) z.playActionByName('idle', 0.2);
    }
    if (s.model) {
        s.model.position.copy(s.startPosition);
        s.model.rotation.copy(s.startRotation);
        s.updateCollisionBounds();
        s.restoreOriginalColor();
        if (s.actions && s.actions.idle) s.playActionByName('idle', 0.2);
    }

    // iniciar interpolación de cámara para un reinicio visual suave
    if (camaraInicial && camaraInicial.position) {
        restartLerp = {
            from: camara.position.clone(),
            to: camaraInicial.position.clone(),
            start: performance.now(),
            duration: 1000
        };
        // si usas OrbitControls, reubica target e interpola también
        if (controles && camaraInicial.target) {
            restartLerp.targetFrom = controles.target.clone();
            restartLerp.targetTo = camaraInicial.target.clone();
        }
    }

    // ocultar overlay tras pequeña espera (empieza fade-out)
    setTimeout(() => { reinicioOverlay.style.display = 'none'; }, 1000);

    // limpiar teclado molesto
    for (const k in teclado) teclado[k] = false;
}

// -----------------------------
// Movimiento, animaciones y lógica de colisión
// -----------------------------
function procesarControlesYAnimaciones(delta) {
    const z = players.zombie;
    const s = players.survivor;

    // actualizar bounds si los modelos se han movido (cada frame para players)
    if (z.loaded && z.model) z.updateCollisionBounds();
    if (s.loaded && s.model) s.updateCollisionBounds();

    // --- Zombie: mover solo si no está bailando (z._dancing) ---
    if (z.loaded && z.model && z.alive && !z._dancing) {
        let inputX = 0, inputZ = 0;
        const running = teclado['shift'];
        if (teclado['w']) inputZ = -1;
        if (teclado['s']) inputZ = 1;
        if (teclado['a']) inputX = -1;
        if (teclado['d']) inputX = 1;

        // cancelar movimientos opuestos
        if (inputZ !== 0 && ((teclado['w'] && teclado['s']) || (teclado['arrowup'] && teclado['arrowdown']))) inputZ = 0;
        if (inputX !== 0 && ((teclado['a'] && teclado['d']) || (teclado['arrowleft'] && teclado['arrowright']))) inputX = 0;

        const speed = running ? velocidadMovimiento * 1.5 : velocidadMovimiento;
        const distancia = speed * delta;

        if (inputX !== 0 || inputZ !== 0) {
            const vec = new THREE.Vector3(inputX, 0, inputZ);
            vec.normalize();
            const dir = vec.clone(); dir.y = 0; dir.normalize();
            z.model.lookAt(z.model.position.clone().add(dir));
            const nuevaPos = z.model.position.clone().add(dir.multiplyScalar(distancia));

            if (!verificarColisionPlayer(z, nuevaPos)) {
                z.model.position.copy(nuevaPos);
            }

            if (running && z.actions && z.actions.run) z.playActionByName('run'); else if (z.actions && z.actions.walk) z.playActionByName('walk');
        } else {
            if (z.actions && z.actions.idle) z.playActionByName('idle');
        }
    }

    // --- Survivor: mover solo si está vivo y no está marcado como isDead (CORRECCIÓN) ---
    if (s.loaded && s.model && s.alive && !s.isDead) {
        let inputX = 0, inputZ = 0;
        const running = teclado['control'];
        if (teclado['arrowup']) inputZ = -1;
        if (teclado['arrowdown']) inputZ = 1;
        if (teclado['arrowleft']) inputX = -1;
        if (teclado['arrowright']) inputX = 1;

        // prevenir retroceso por teclas opuestas
        if (inputZ !== 0 && (teclado['arrowup'] && teclado['arrowdown'])) inputZ = 0;
        if (inputX !== 0 && (teclado['arrowleft'] && teclado['arrowright'])) inputX = 0;

        const speed = running ? velocidadMovimiento * 1.4 : velocidadMovimiento;
        const distancia = speed * delta;

        if (inputX !== 0 || inputZ !== 0) {
            const vec = new THREE.Vector3(inputX, 0, inputZ);
            // --- CORRECCIÓN: normalizar la dirección antes de aplicar velocidad ---
            vec.normalize();
            const dir = vec.clone(); dir.y = 0; dir.normalize();
            s.model.lookAt(s.model.position.clone().add(dir));
            const nuevaPos = s.model.position.clone().add(dir.multiplyScalar(distancia));

            if (!verificarColisionPlayer(s, nuevaPos)) {
                s.model.position.copy(nuevaPos);
            }
            if (running && s.actions && s.actions.run) s.playActionByName('run'); else if (s.actions && s.actions.walk) s.playActionByName('walk');
        } else {
            if (s.actions && s.actions.idle) s.playActionByName('idle');
        }
    } else {
        // Si está muerto o marcado como isDead, asegurar que la animación de idle no se active equivocadamente
        if (s.loaded && s.model && s.actions && s.actions.die && s.isDead) {
            // ya está en die; no permitir override
        }
    }

    // --- Detección de "toque real" por distancia ---
    // Solo si ambos cargados y survivor está vivo
    if (z.loaded && s.loaded && z.alive && s.alive) {
        // usamos distancia centro-centro; 80 es aprox para modelos de escala similar
        const distancia = z.model.position.distanceTo(s.model.position);
        const umbral = 80; // ajusta si es necesario (80..100)
        if (distancia <= umbral) {
            // iniciar secuencia solo si zombie no está ya bailando
            if (!z._dancing) {
                z._dancing = true;

                // asegurar separación correcta (evita solapamiento)
                mantenerSeparacionEnContacto(z, s, umbral);

                // reproducir anim de dance (una sola vez)
                if (z.actions && z.actions.dance) {
                    z.actions.dance.reset().fadeIn(0.1).play();
                } else if (z.actions && z.actions.attack) {
                    // fallback: si no hay dance, reproducir attack una vez
                    z.actions.attack.reset().fadeIn(0.1).play();
                }

                // reproducir anim de muerte del survivor (si existe)
                if (s.actions && s.actions.die) {
                    s.actions.die.reset().fadeIn(0.1).play();
                } else {
                    // fallback: cambiar color para indicar muerte
                    s.model.traverse(child => { if (child.isMesh) child.material.color.set(0x990000); });
                }

                // marcar vivo->muerto
                s.alive = false;
                s.isDead = true; // <-- CORRECCIÓN: detener entradas y movimiento
                // Detener cualquier movimiento o entrada del survivor
                for (const k in teclado) teclado[k] = false;

                // Usar evento "finished" del mixer del zombie para saber cuando termina el baile
                if (z.mixer && z.actions && z.actions.dance) {
                    const onFinished = (e) => {
                        if (e.action === z.actions.dance) {
                            try { z.mixer.removeEventListener('finished', onFinished); } catch(e) {}

                            // --------------- CORRECCIÓN: restaurar y "levantar" al survivor ---------------
                            // Restaurar posiciones iniciales
                            if (s.model) {
                                s.model.position.copy(s.startPosition);
                                s.model.rotation.copy(s.startRotation);
                                s.updateCollisionBounds();
                                s.restoreOriginalColor();
                            }
                            if (z.model) {
                                z.model.position.copy(z.startPosition);
                                z.model.rotation.copy(z.startRotation);
                                z.updateCollisionBounds();
                                z.restoreOriginalColor();
                            }

                            // Reiniciar estados (revivir)
                            s.isDead = false;
                            for (const a in s.actions) s.actions[a].stop(); // limpia todas las animaciones activas
                            s.playActionByName('idle');

                            for (const a in z.actions) z.actions[a].stop();
                            z.playActionByName('idle');

                            // luego reiniciamos el juego (visual y lógicos)
                            setTimeout(() => scheduleRestart(0), 500);
                        }
                    };
                    z.mixer.addEventListener('finished', onFinished);
                } else {
                    // fallback: esperar tiempo fijo (duración aproximada de baile + 2s)
                    const dur = (z.actions && z.actions.dance && z.actions.dance._clip) ? z.actions.dance._clip.duration * 1000 : 2000;
                    setTimeout(() => scheduleRestart(0), dur + 2000);
                }
            }
        }
    }
}

// -----------------------------
// Funciones auxiliares para evitar penetración y mantener separación
// -----------------------------
function mantenerSeparacionEnContacto(zombie, survivor, umbral) {
    if (!zombie.model || !survivor.model) return;
    const dir = zombie.model.position.clone().sub(survivor.model.position).normalize();
    // si el vector es 0 (mismo punto) generar uno aleatorio
    if (dir.length() === 0) dir.set(Math.random() * 0.01, 0, Math.random() * 0.01).normalize();
    // colocar zombie justo fuera del umbral para evitar solapamiento visual
    const targetPos = survivor.model.position.clone().add(dir.multiplyScalar(umbral + 1));
    zombie.model.position.copy(targetPos);
    // actualizar bounds inmediatamente
    zombie.updateCollisionBounds();
    survivor.updateCollisionBounds();
}

function separarSiSolapaConPlayer(player, otherPlayer, nuevaPos) {
    // devuelve true si hubo separación aplicada (y por tanto no seguir moviendo), false si no hubo solapamiento
    if (!player.model || !otherPlayer.model) return false;
    const tempBox = new THREE.Box3().setFromObject(player.model);
    const desplaz = nuevaPos.clone().sub(player.model.position);
    tempBox.translate(desplaz);
    const otherBox = new THREE.Box3().setFromObject(otherPlayer.model);
    if (tempBox.intersectsBox(otherBox)) {
        // empujar al player ligeramente en la dirección opuesta del desplazamiento
        const penetrationDir = desplaz.clone().normalize().multiplyScalar(-0.25);
        player.model.position.add(penetrationDir);
        return true;
    }
    return false;
}

// -----------------------------
// Colisiones contra objetos del mundo (para movimiento)
// Mejoras: uso de boundingSphere para primera pasada (rápida), luego Box3 si es necesario
// -----------------------------
function verificarColisionPlayer(player, nuevaPos) {
    if (!player.model) return false;

    // Bounding sphere rápido del jugador
    const playerBox = new THREE.Box3().setFromObject(player.model);
    const playerSphere = playerBox.getBoundingSphere(new THREE.Sphere());
    const desplaz = nuevaPos.clone().sub(player.model.position);
    playerBox.translate(desplaz);
    const playerSphereTranslated = new THREE.Sphere(playerSphere.center.clone().add(desplaz), playerSphere.radius);

    // primera pasada: distancia rápida con spheres precomputados
    for (let i = 0; i < boundingSpheresColisionables.length; i++) {
        const bs = boundingSpheresColisionables[i];
        // distancia entre centros
        const d = playerSphereTranslated.center.distanceTo(bs.center);
        if (d > (playerSphereTranslated.radius + bs.radius + 10)) continue; // margen extra pequeño
        // si pasa la prueba, usar Box3 intersection más exacta
        if (playerBox.intersectsBox(boundingBoxesColisionables[i])) return true;
    }

    // evita solapamiento entre players (para no teletransportarlos al coincidir)
    const other = (player === players.zombie) ? players.survivor : players.zombie;
    if (other && other.model) {
        const otherBox = new THREE.Box3().setFromObject(other.model);
        if (playerBox.intersectsBox(otherBox)) return true;
    }
    return false;
}

// -----------------------------
// Loop principal de animación
// -----------------------------
function animarEscena() {
    requestAnimationFrame(animarEscena);
    if (!cronometro) cronometro = new THREE.Clock();
    const delta = cronometro.getDelta();

    // actualizar mixers de ambos players
    if (players.zombie && players.zombie.mixer) players.zombie.mixer.update(delta);
    if (players.survivor && players.survivor.mixer) players.survivor.mixer.update(delta);

    // procesar movimiento y lógica
    procesarControlesYAnimaciones(delta);

    // si hay interpolación de cámara en curso, aplicarla (visual)
    if (restartLerp) {
        const now = performance.now();
        const t = Math.min(1, (now - restartLerp.start) / restartLerp.duration);
        camara.position.lerpVectors(restartLerp.from, restartLerp.to, t);
        if (controles && restartLerp.targetFrom && restartLerp.targetTo) {
            controles.target.lerpVectors(restartLerp.targetFrom, restartLerp.targetTo, t);
            controles.update();
        }
        if (t >= 1) restartLerp = null;
    }

    // render y stats
    renderizador.render(escenario, camara);
    estadisticas.update();
}

// -----------------------------
// Función original de compatibilidad (no usada para players ahora)
// -----------------------------
function verificarColision(nuevaPosicion) {
    return false;
}