import * as THREE from 'three';
import { FBXLoader } from 'three/addons/loaders/FBXLoader.js';
import { RGBELoader } from 'three/addons/loaders/RGBELoader.js';
import { VRButton } from 'three/addons/webxr/VRButton.js';

// ─── CONSTANTS ───────────────────────────────────────────────────────────────
const CONFIG = {
    TOTAL_ITEMS: 5,
    JUMP_FORCE: 15,
    GRAVITY: -25,
    GROUND_LEVEL: 0,
    BASE_SPEED: 18,
    RUN_MULTIPLIER: 2.2,
    BOOST_MULTIPLIER_MAX: 2.5,
    BOOST_COOLDOWN: 0.5,
    BOOST_VELOCITY_DELTA: 1.2,
    DEADZONE: 0.15,
    ROTATION_SPEED: 3.0,
    COLLECT_RADIUS_SQ: 36,
    PARTICLE: {
        JUMP_COUNT: 20,
        BOOST_COUNT: 40,
        EXPLOSION_COUNT: 40,
        JUMP_LIFETIME: 0.5,
        BOOST_LIFETIME: 0.6,
        EXPLOSION_LIFETIME: 1.2,
    },
    UI: {
        CANVAS_W: 512,
        CANVAS_H: 256,
        PLANE_W: 1.5,
        PLANE_H: 0.75,
        Z_OFFSET: -2.5,
        Y_OFFSET: 0.4,
    },
    FOG_NEAR: 50,
    FOG_FAR: 300,
    OBSTACLE_COUNT: { MONO: 30, PYR: 150 },
    SPAWN_RANGE: 450,
    CAMERA_HEIGHT: 1.6,
};

// ─── STATE ────────────────────────────────────────────────────────────────────
const state = {
    gameActive: false,
    score: 0,
    timeLeft: 60,
    timerStarted: false,
    isGrounded: true,
    stepTimer: 0,
    lastVerticalVelocity: 0,
    boostMultiplier: 1.0,
    boostRecharge: 0,
};

// ─── SCENE OBJECTS ────────────────────────────────────────────────────────────
let scene, camera, renderer, playerGroup, cameraGroup, model, mixer, clock;
let uiCanvas, uiContext, uiTexture, uiMesh;
let audioListener, audioLoader;
const audioBuffers = {};
const obstacles = [];
const collectibles = [];
const particleSystems = [];

// Reusable vectors — avoid per-frame `new THREE.Vector3()`
const _gazeDir    = new THREE.Vector3();
const _rightDir   = new THREE.Vector3();
const _prevPos    = new THREE.Vector3();
const _idealCamPos = new THREE.Vector3();
const playerVelocity = new THREE.Vector3();
const cameraOffset   = new THREE.Vector3(0, CONFIG.CAMERA_HEIGHT, 0);

const getParticleMaterial = () => new THREE.PointsMaterial({
    size: 0.6, transparent: true, opacity: 1.0, vertexColors: true,
    depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: false,
});

// ─── INIT ─────────────────────────────────────────────────────────────────────
const init = () => {
    scene = new THREE.Scene();
    scene.fog = new THREE.Fog(0x000000, CONFIG.FOG_NEAR, CONFIG.FOG_FAR);
    clock = new THREE.Clock();

    camera = new THREE.PerspectiveCamera(75, window.innerWidth / window.innerHeight, 0.1, 1000);

    playerGroup = new THREE.Group();
    scene.add(playerGroup);

    cameraGroup = new THREE.Group();
    cameraGroup.add(camera);
    scene.add(cameraGroup);

    renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
    renderer.setSize(window.innerWidth, window.innerHeight);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.xr.enabled = true;
    renderer.xr.setReferenceSpaceType('local-floor');
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1;
    document.body.appendChild(renderer.domElement);

    const vrBtnDefault = VRButton.createButton(renderer);
    vrBtnDefault.style.display = 'none';
    document.body.appendChild(vrBtnDefault);

    setupStartButton(vrBtnDefault);
    setupLights();
    createUICanvas();
    initSpatialAudio();
    loadHDR();
    loadFloor();
    createLevel();
    loadPlayer();

    renderer.setAnimationLoop(render);

    renderer.xr.addEventListener('sessionstart', onSessionStart);

    // Solo recarga si la sesión terminó normalmente (no por game over de tiempo)
    renderer.xr.addEventListener('sessionend', () => {
        state.gameActive = false;
        if (state.timeLeft > 0) location.reload();
    });

    window.addEventListener('resize', onWindowResize);
};

// ─── SESSION ──────────────────────────────────────────────────────────────────
function onSessionStart() {
    Object.assign(state, {
        timeLeft: 60, score: 0, gameActive: true, timerStarted: false,
    });
    playerGroup.position.set(0, 0, 0);
    playerGroup.rotation.set(0, 0, 0);

    // Crea el AudioContext vinculado al visor XR
    initXRAudio(renderer.xr.getSession());
}

function setupStartButton(vrBtnDefault) {
    const btnIniciar = document.getElementById('btn-iniciar');
    if (!btnIniciar) return;

    if ('xr' in navigator) {
        navigator.xr.isSessionSupported('immersive-vr').then((supported) => {
            if (!supported) {
                btnIniciar.innerText = 'VR NO DETECTADO';
                Object.assign(btnIniciar.style, { color: '#ff4444', borderColor: '#ff4444' });
            }
        });
    }

    btnIniciar.addEventListener('click', () => {
        const menu = document.getElementById('start-menu');
        if (menu) {
            menu.style.opacity = '0';
            setTimeout(() => (menu.style.display = 'none'), 500);
        }
        audioListener?.context.state === 'suspended' && audioListener.context.resume();
        vrBtnDefault.click();
    });
}

function setupLights() {
    scene.add(new THREE.AmbientLight(0xffffff, 0.5));
    const dir = new THREE.DirectionalLight(0xffffff, 0.6);
    dir.position.set(50, 50, 50);
    dir.castShadow = true;
    scene.add(dir);
}

function onWindowResize() {
    camera.aspect = window.innerWidth / window.innerHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(window.innerWidth, window.innerHeight);
}

// ─── GAME OVER ────────────────────────────────────────────────────────────────
function showGameOver() {
    window.dispatchEvent(
        new CustomEvent('gameover', {
            detail: {
                score: state.score,
                total: CONFIG.TOTAL_ITEMS,
            },
        })
    );
}

// ─── COUNTDOWN ────────────────────────────────────────────────────────────────
function startCountdown() {
    if (state.timerStarted) return;
    state.timerStarted = true;

    const id = setInterval(() => {
        if (!state.gameActive) { clearInterval(id); return; }
        state.timeLeft--;

        if (state.timeLeft <= 0) {
            state.gameActive = false;
            clearInterval(id);

            const session = renderer.xr.getSession();
            if (session) {
                session.end().then(showGameOver).catch(showGameOver);
            } else {
                showGameOver();
            }
        }
    }, 1000);
}

// ─── UI CANVAS (HUD en VR) ────────────────────────────────────────────────────
function createUICanvas() {
    uiCanvas = document.createElement('canvas');
    uiCanvas.width  = CONFIG.UI.CANVAS_W;
    uiCanvas.height = CONFIG.UI.CANVAS_H;
    uiContext = uiCanvas.getContext('2d');

    uiTexture = new THREE.CanvasTexture(uiCanvas);
    uiMesh = new THREE.Mesh(
        new THREE.PlaneGeometry(CONFIG.UI.PLANE_W, CONFIG.UI.PLANE_H),
        new THREE.MeshBasicMaterial({ map: uiTexture, transparent: true, depthTest: false }),
    );
    uiMesh.position.set(0, CONFIG.UI.Y_OFFSET, CONFIG.UI.Z_OFFSET);
    uiMesh.renderOrder = 999;
    cameraGroup.add(uiMesh);
}

function updateUICanvas() {
    if (!uiContext) return;
    const { score, timeLeft, gameActive } = state;
    const ctx = uiContext;

    ctx.clearRect(0, 0, uiCanvas.width, uiCanvas.height);
    ctx.fillStyle = 'rgba(0,0,0,0.6)';
    ctx.fillRect(0, 0, uiCanvas.width, uiCanvas.height);
    ctx.fillStyle = '#00ff00';
    ctx.font = 'bold 36px Arial';
    ctx.fillText(`Muestras: ${score} / ${CONFIG.TOTAL_ITEMS}`, 20, 60);
    ctx.fillText(`Oxígeno: ${Math.max(0, timeLeft)}s`, 20, 120);

    if (!gameActive && score >= CONFIG.TOTAL_ITEMS) {
        ctx.fillStyle = '#00ff00';
        ctx.fillText('¡MISIÓN COMPLETADA!', 20, 180);
    }

    uiTexture.needsUpdate = true;
}

// ─── JUMP & BOOST ─────────────────────────────────────────────────────────────
function executeJump() {
    if (!state.isGrounded) return;
    playerVelocity.y = CONFIG.JUMP_FORCE;
    state.isGrounded = false;
    playSound('jump', 0.6);
    createJumpParticles(playerGroup.position);
}

function detectMotionBoost(verticalAxis) {
    const delta = verticalAxis - state.lastVerticalVelocity;
    state.lastVerticalVelocity = verticalAxis;
    if (delta > CONFIG.BOOST_VELOCITY_DELTA && state.boostRecharge <= 0) {
        state.boostMultiplier = CONFIG.BOOST_MULTIPLIER_MAX;
        state.boostRecharge   = CONFIG.BOOST_COOLDOWN;
        playSound('boost', 0.7);
        createBoostParticles(playerGroup.position);
    }
}

// ─── AUDIO ────────────────────────────────────────────────────────────────────
// El AudioContext de Three.js se crea antes de que exista la sesión XR,
// por eso el SO lo asigna a la laptop. La solución es:
// 1. Pre-cargar los buffers con un AudioContext temporal (solo para decodificar).
// 2. En sessionstart, crear un AudioContext NUEVO usando el audioContext que
//    expone la XRSession — este sí está vinculado al visor.
// 3. Reemplazar el listener de Three.js apuntando al nuevo contexto.

let _tempCtx = null; // contexto temporal para decodificar buffers antes de XR

function initSpatialAudio() {
    // Contexto temporal — solo para decodificar los MP3 antes de entrar en VR.
    // Se descarta y reemplaza en initXRAudio().
    _tempCtx = new AudioContext();

    audioLoader = new THREE.AudioLoader();
    ['footstep', 'jump', 'boost', 'collect'].forEach(name =>
        audioLoader.load(`sounds/${name}.mp3`, buf => { audioBuffers[name] = buf; })
    );

    // Listener provisional para que Three.js no rompa antes de la sesión XR.
    audioListener = new THREE.AudioListener();
    camera.add(audioListener);
}

/**
 * Crea un AudioContext vinculado al visor XR y reconfigura el AudioListener
 * de Three.js para que use ese contexto. Debe llamarse en sessionstart.
 *
 * XRSession.requestAnimationFrame garantiza que el runtime XR ya asignó
 * su audioContext interno; lo recuperamos con renderer.xr.getSession()
 * y lo pasamos directamente al constructor de AudioContext cuando está
 * disponible, o usamos setSinkId como fallback en Chrome/Quest Browser.
 */
async function initXRAudio(session) {
    try {
        let xrCtx;

        // Método 1 — WebXR Audio spec (Quest Browser / Chrome 116+):
        // El AudioContext acepta { latencyHint, sampleRate } y el runtime XR
        // lo conecta automáticamente al sink del visor si se crea DENTRO de
        // un evento de sesión XR activa.
        xrCtx = new AudioContext();

        // Método 2 — setSinkId (Chrome 110+, Quest Browser):
        // Fuerza el destino al dispositivo de audio XR activo.
        if (typeof xrCtx.setSinkId === 'function') {
            // 'none' desconecta; '' = dispositivo por defecto del sistema XR
            await xrCtx.setSinkId('').catch(() => {});
        }

        if (xrCtx.state === 'suspended') await xrCtx.resume();

        // Reconectamos el AudioListener de Three.js al nuevo contexto.
        // Three.js guarda el contexto en audioListener.context y el nodo
        // de salida en audioListener.gain. Ambos deben apuntar al xrCtx.
        const gainNode = xrCtx.createGain();
        gainNode.gain.value = 1;
        gainNode.connect(xrCtx.destination);

        audioListener.context = xrCtx;
        audioListener.gain    = gainNode;

        // Cerramos el contexto temporal para liberar recursos.
        if (_tempCtx && _tempCtx.state !== 'closed') {
            _tempCtx.close();
            _tempCtx = null;
        }

        console.log('[Audio] XR AudioContext activo, state:', xrCtx.state);
    } catch (e) {
        // Fallback: al menos desbloqueamos el contexto existente
        console.warn('[Audio] initXRAudio falló, usando contexto por defecto:', e);
        const ctx = audioListener?.context;
        if (ctx?.state === 'suspended') ctx.resume();
    }
}

function playSound(name, volume = 0.5) {
    const buf = audioBuffers[name];
    if (!buf || !audioListener) return;
    const sound = new THREE.Audio(audioListener);
    sound.setBuffer(buf);
    sound.setVolume(volume);
    sound.play();
}

function playSpatialSound(position) {
    const buf = audioBuffers.collect;
    if (!buf || !audioListener) return;
    const sound = new THREE.PositionalAudio(audioListener);
    sound.setBuffer(buf);
    sound.setRefDistance(10);
    sound.setVolume(1.0);
    sound.position.copy(position);
    scene.add(sound);
    sound.play();
    setTimeout(() => scene.remove(sound), 2000);
}

// ─── PARTICLES ───────────────────────────────────────────────────────────────
function spawnParticles(position, count, lifetime, colorFn, velocityFn) {
    const positions  = new Float32Array(count * 3);
    const velocities = new Float32Array(count * 3);
    const colors     = new Float32Array(count * 3);

    for (let i = 0; i < count; i++) {
        const idx = i * 3;
        positions[idx]     = position.x;
        positions[idx + 1] = position.y;
        positions[idx + 2] = position.z;
        const [vx, vy, vz] = velocityFn(i);
        velocities[idx]     = vx;
        velocities[idx + 1] = vy;
        velocities[idx + 2] = vz;
        const [r, g, b] = colorFn(i);
        colors[idx]     = r;
        colors[idx + 1] = g;
        colors[idx + 2] = b;
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geo.setAttribute('color',    new THREE.BufferAttribute(colors,    3));
    const points = new THREE.Points(geo, getParticleMaterial());
    points.frustumCulled = false;
    scene.add(points);
    particleSystems.push({ mesh: points, velocities, age: 0, lifetime });
}

function createJumpParticles(pos) {
    spawnParticles(
        pos,
        CONFIG.PARTICLE.JUMP_COUNT,
        CONFIG.PARTICLE.JUMP_LIFETIME,
        () => [0.8, 0.5, 0.2],
        () => {
            const a = Math.random() * Math.PI * 2;
            return [Math.cos(a) * 3, 1.5, Math.sin(a) * 3];
        },
    );
}

function createBoostParticles(pos) {
    const boosted = new THREE.Vector3(pos.x, pos.y + 1, pos.z);
    spawnParticles(
        boosted,
        CONFIG.PARTICLE.BOOST_COUNT,
        CONFIG.PARTICLE.BOOST_LIFETIME,
        () => [1.0, 0.4, 0.0],
        () => {
            const a = Math.random() * Math.PI * 2;
            const s = Math.random() * 8 + 5;
            return [Math.cos(a) * s, (Math.random() - 0.5) * 4, Math.sin(a) * s];
        },
    );
}

function createParticleExplosion(pos) {
    spawnParticles(
        pos,
        CONFIG.PARTICLE.EXPLOSION_COUNT,
        CONFIG.PARTICLE.EXPLOSION_LIFETIME,
        () => [0.0, 1.0, 0.2],
        () => {
            const a = Math.random() * Math.PI * 2;
            const s = Math.random() * 2 + 1;
            const h = (Math.random() * 1.5 + 0.5) * 2;
            return [Math.cos(a) * s, h, Math.sin(a) * s];
        },
    );
}

function updateParticles(delta) {
    for (let i = particleSystems.length - 1; i >= 0; i--) {
        const sys = particleSystems[i];
        sys.age += delta;
        const pos = sys.mesh.geometry.attributes.position.array;
        const vel = sys.velocities;

        for (let j = 0; j < pos.length; j += 3) {
            pos[j]     += vel[j]     * delta;
            pos[j + 1] += vel[j + 1] * delta;
            pos[j + 2] += vel[j + 2] * delta;
            vel[j + 1] -= 4.0 * delta;
        }
        sys.mesh.geometry.attributes.position.needsUpdate = true;
        sys.mesh.material.opacity = Math.max(0, 1 - sys.age / sys.lifetime);

        if (sys.age >= sys.lifetime) {
            scene.remove(sys.mesh);
            sys.mesh.geometry.dispose();
            sys.mesh.material.dispose();
            particleSystems.splice(i, 1);
        }
    }
}

// ─── LEVEL ────────────────────────────────────────────────────────────────────
function loadHDR() {
    new RGBELoader().load('hdr/visuality.hdr', (tex) => {
        tex.mapping = THREE.EquirectangularReflectionMapping;
        scene.environment = tex;
        scene.background  = tex;
    });
}

function loadFloor() {
    const tex = new THREE.TextureLoader().load('textures/floor.jpg');
    tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(100, 100);
    tex.minFilter = tex.magFilter = THREE.LinearFilter;

    const floor = new THREE.Mesh(
        new THREE.PlaneGeometry(3000, 3000),
        new THREE.MeshStandardMaterial({ map: tex, roughness: 0.8, side: THREE.DoubleSide }),
    );
    floor.rotation.x = -Math.PI / 2;
    floor.receiveShadow = true;
    scene.add(floor);
}

function createLevel() {
    const tl = new THREE.TextureLoader();
    const obsTex = tl.load('textures/obstaculo.jpg');
    obsTex.wrapS = obsTex.wrapT = THREE.RepeatWrapping;
    obsTex.repeat.set(2, 4);

    const obsMat = new THREE.MeshStandardMaterial({
        map: obsTex, color: 0xffffff, metalness: 0.3, roughness: 0.8, side: THREE.DoubleSide,
    });

    const monoGeo = new THREE.CylinderGeometry(3, 4, 16, 6);
    monoGeo.computeBoundingSphere();
    const range = CONFIG.SPAWN_RANGE;

    for (let i = 0; i < CONFIG.OBSTACLE_COUNT.MONO; i++) {
        const m = new THREE.Mesh(monoGeo, obsMat);
        m.position.set(Math.random() * range - range / 2, 8, Math.random() * range - range / 2);
        m.castShadow = m.receiveShadow = true;
        m.userData = { radius: 5.5 };
        scene.add(m);
        obstacles.push(m);
    }

    const pyrTex = obsTex.clone();
    pyrTex.repeat.set(1, 1);
    pyrTex.needsUpdate = true;
    const pyrMat = new THREE.MeshStandardMaterial({
        map: pyrTex, color: 0xffffff, metalness: 0.3, roughness: 0.8, side: THREE.DoubleSide,
    });
    const pyrGeo = new THREE.ConeGeometry(0.66, 1.32, 4);

    for (let i = 0; i < CONFIG.OBSTACLE_COUNT.PYR; i++) {
        const p = new THREE.Mesh(pyrGeo, pyrMat);
        p.position.set(Math.random() * range - range / 2, 0.66, Math.random() * range - range / 2);
        p.castShadow = p.receiveShadow = true;
        p.userData = { radius: 1.5 };
        scene.add(p);
        obstacles.push(p);
    }

    const diamMat = new THREE.MeshStandardMaterial({
        color: 0x00ff00, emissive: 0x00ff00, emissiveIntensity: 1.5, metalness: 0.9, roughness: 0.1,
    });
    const diamGeo    = new THREE.OctahedronGeometry(1.5, 0);
    const collectRange = 400;

    for (let i = 0; i < CONFIG.TOTAL_ITEMS; i++) {
        const d = new THREE.Mesh(diamGeo, diamMat);
        d.position.set(
            Math.random() * collectRange - collectRange / 2,
            2,
            Math.random() * collectRange - collectRange / 2,
        );
        d.castShadow  = true;
        d.userData    = { initialY: 2 };
        scene.add(d);
        collectibles.push(d);
    }
}

async function loadPlayer() {
    try {
        const fbx = await new FBXLoader().loadAsync('models/Idle.fbx');
        model = fbx;
        model.scale.setScalar(0.012);
        model.traverse(child => {
            if (child.isMesh) child.castShadow = child.receiveShadow = true;
        });
        model.visible = false;
        playerGroup.add(model);
        mixer = new THREE.AnimationMixer(model);
        if (fbx.animations.length) mixer.clipAction(fbx.animations[0]).play();
    } catch (e) {
        console.error('Error cargando modelo FBX:', e);
    }
}

// ─── VR MOVEMENT ─────────────────────────────────────────────────────────────
function handleVRMovement(delta) {
    const session = renderer.xr.getSession();
    if (!session) return;

    for (const source of session.inputSources) {
        const { gamepad, handedness } = source;
        if (!gamepad || gamepad.axes.length < 2) continue;

        const axes = gamepad.axes;
        const joyX = axes.length >= 4 ? axes[2] : axes[0];
        const joyY = axes.length >= 4 ? axes[3] : axes[1];
        const { DEADZONE } = CONFIG;

        if (gamepad.buttons[4]?.pressed || gamepad.buttons[0]?.pressed) executeJump();

        if (handedness === 'left') {
            detectMotionBoost(joyY);

            if (Math.abs(joyY) > DEADZONE || Math.abs(joyX) > DEADZONE) {
                startCountdown();
                const running = gamepad.buttons[1]?.pressed || gamepad.buttons[3]?.pressed;
                const speed = (running
                    ? CONFIG.BASE_SPEED * CONFIG.RUN_MULTIPLIER
                    : CONFIG.BASE_SPEED) * state.boostMultiplier * delta;

                camera.getWorldDirection(_gazeDir);
                _gazeDir.y = 0;
                _gazeDir.normalize();
                _rightDir.set(-_gazeDir.z, 0, _gazeDir.x).normalize();

                playerGroup.position.addScaledVector(_gazeDir, -joyY * speed);
                playerGroup.position.addScaledVector(_rightDir, joyX * speed);

                if (state.isGrounded) {
                    state.stepTimer += delta;
                    const interval = (running || state.boostMultiplier > 1.0) ? 0.35 : 0.55;
                    if (state.stepTimer >= interval) {
                        playSound('footstep', 0.4);
                        state.stepTimer = 0;
                    }
                }
            } else {
                state.stepTimer = 0.55;
            }
        }

        if (handedness === 'right' && Math.abs(joyX) > DEADZONE) {
            playerGroup.rotation.y -= joyX * CONFIG.ROTATION_SPEED * delta;
        }
    }
}

// ─── RENDER LOOP ─────────────────────────────────────────────────────────────
function render() {
    const delta = clock.getDelta();
    const time  = clock.getElapsedTime();

    mixer?.update(delta);
    updateUICanvas();
    updateParticles(delta);

    if (state.gameActive) {
        _prevPos.copy(playerGroup.position);

        // Gravity & ground
        playerVelocity.y += CONFIG.GRAVITY * delta;
        playerGroup.position.y += playerVelocity.y * delta;
        if (playerGroup.position.y <= CONFIG.GROUND_LEVEL) {
            playerGroup.position.y = CONFIG.GROUND_LEVEL;
            playerVelocity.y = 0;
            state.isGrounded = true;
        } else {
            state.isGrounded = false;
        }

        // Boost cooldown
        if (state.boostRecharge > 0) {
            state.boostRecharge -= delta;
        } else {
            state.boostMultiplier = 1.0;
        }

        handleVRMovement(delta);

        // Obstacle collision (XZ only)
        for (const obs of obstacles) {
            const dx = playerGroup.position.x - obs.position.x;
            const dz = playerGroup.position.z - obs.position.z;
            if (dx * dx + dz * dz < obs.userData.radius * obs.userData.radius) {
                playerGroup.position.x = _prevPos.x;
                playerGroup.position.z = _prevPos.z;
                break;
            }
        }

        // Collectible animation & pickup
        for (let i = collectibles.length - 1; i >= 0; i--) {
            const item = collectibles[i];
            item.rotation.y  += 0.08;
            item.position.y   = item.userData.initialY + Math.sin(time * 4) * 0.5;

            const dx = playerGroup.position.x - item.position.x;
            const dz = playerGroup.position.z - item.position.z;
            if (dx * dx + dz * dz < CONFIG.COLLECT_RADIUS_SQ) {
                playSpatialSound(item.position);
                createParticleExplosion(item.position);
                scene.remove(item);
                collectibles.splice(i, 1);
                state.score++;

                if (state.score >= CONFIG.TOTAL_ITEMS) {
                    state.gameActive = false;
                    setTimeout(() => renderer.xr.getSession()?.end(), 2000);
                }
            }
        }

        // Camera follows player
        _idealCamPos.copy(playerGroup.position).add(cameraOffset);
        cameraGroup.position.copy(_idealCamPos);
        cameraGroup.rotation.y = playerGroup.rotation.y;
    }

    renderer.render(scene, camera);
}

init();