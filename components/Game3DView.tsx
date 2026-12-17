import React, { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import * as Types from '../types';
import * as Constants from '../constants';

export interface BulletTrail3D {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  startTime: number;
  duration: number;
  color: string;
}

interface Game3DViewProps {
  gameState: Types.GameState;
  bulletTrailsRef: React.MutableRefObject<BulletTrail3D[]>;
  damageNumbersRef: React.MutableRefObject<Types.DamageNumber[]>;
  pitchRef: React.MutableRefObject<number>;
  isPointerLocked: boolean;
  onPointerLockChange: (locked: boolean) => void;
  onLookDelta: (deltaYaw: number, deltaPitch: number) => void;
  onFirstPersonAction: () => void;
  onTouchMoveJoystick: (vec: { x: number; y: number } | null, sprinting: boolean) => void;
}

const WALL_HEIGHT = 1.65;
const EYE_HEIGHT = 0.78;

function createDamageSpriteTexture(value: number, color: string): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 64;
  const ctx = canvas.getContext('2d')!;
  ctx.clearRect(0, 0, 128, 64);
  ctx.font = 'bold 36px monospace';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.strokeStyle = 'rgba(0,0,0,0.9)';
  ctx.lineWidth = 6;
  const text = value === 0 ? '免疫' : `-${value}`;
  ctx.strokeText(text, 64, 32);
  ctx.fillStyle = color;
  ctx.fillText(text, 64, 32);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

export const Game3DView: React.FC<Game3DViewProps> = ({
  gameState,
  bulletTrailsRef,
  damageNumbersRef,
  pitchRef,
  isPointerLocked,
  onPointerLockChange,
  onLookDelta,
  onFirstPersonAction,
  onTouchMoveJoystick,
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const latestStateRef = useRef<Types.GameState>(gameState);
  latestStateRef.current = gameState;

  const [aimTargetHint, setAimTargetHint] = useState<string | null>(null);
  const touchLookRef = useRef<{ id: number; x: number; y: number } | null>(null);
  const touchMoveRef = useRef<{ id: number; startX: number; startY: number } | null>(null);

  // Refs for latest callbacks inside Three.js / DOM listeners
  const callbacksRef = useRef({
    onPointerLockChange,
    onLookDelta,
    onFirstPersonAction,
  });
  callbacksRef.current = {
    onPointerLockChange,
    onLookDelta,
    onFirstPersonAction,
  };

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    // --- SCENE, CAMERA, RENDERER ---
    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x030206);
    scene.fog = new THREE.FogExp2(0x030206, 0.24);

    const camera = new THREE.PerspectiveCamera(
      75,
      container.clientWidth / Math.max(1, container.clientHeight),
      0.08,
      35
    );
    camera.rotation.order = 'YXZ';

    const renderer = new THREE.WebGLRenderer({
      antialias: true,
      powerPreference: 'high-performance',
    });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.setSize(container.clientWidth, container.clientHeight);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.05;
    container.appendChild(renderer.domElement);

    // --- TEXTURES ---
    const loader = new THREE.TextureLoader();
    const loadTex = (url: string, repeat?: number) => {
      const t = loader.load(url);
      t.colorSpace = THREE.SRGBColorSpace;
      if (repeat) {
        t.wrapS = THREE.RepeatWrapping;
        t.wrapT = THREE.RepeatWrapping;
        t.repeat.set(repeat, repeat);
      }
      return t;
    };

    const wallFaceTex = loadTex('/assets/wall_face.png');
    const wallTopTex = loadTex('/assets/wall_top.png', Constants.MAP_SIZE);
    const floorTex = loadTex('/assets/floor.png', Constants.MAP_SIZE);
    const monsterTex = loadTex('/assets/monster.png');
    const bossTex = loadTex('/assets/boss.png');
    const chestClosedTex = loadTex('/assets/chest_closed.png');
    const chestOpenTex = loadTex('/assets/chest_open.png');

    // --- LIGHTING ---
    const ambientLight = new THREE.AmbientLight(0x1f1c2e, 0.42);
    scene.add(ambientLight);

    // Close-range dim aura so player isn't 100% blind when flashlight is off
    const playerAura = new THREE.PointLight(0x475569, 0.7, 2.8, 2);
    scene.add(playerAura);

    // Flashlight SpotLight
    const flashlight = new THREE.SpotLight(0xfff6d6, 7.5, 16, Math.PI / 5.2, 0.55, 1.4);
    const flashlightTarget = new THREE.Object3D();
    scene.add(flashlight);
    scene.add(flashlightTarget);
    flashlight.target = flashlightTarget;

    // --- FLOOR & CEILING ---
    const mapSize = Constants.MAP_SIZE;
    const floorGeo = new THREE.PlaneGeometry(mapSize, mapSize);
    const floorMat = new THREE.MeshStandardMaterial({
      map: floorTex,
      roughness: 0.9,
      metalness: 0.1,
    });
    const floorMesh = new THREE.Mesh(floorGeo, floorMat);
    floorMesh.rotation.x = -Math.PI / 2;
    floorMesh.position.set(mapSize / 2, 0, mapSize / 2);
    scene.add(floorMesh);

    const ceilGeo = new THREE.PlaneGeometry(mapSize, mapSize);
    const ceilMat = new THREE.MeshStandardMaterial({
      map: wallTopTex,
      color: 0x262630,
      roughness: 0.95,
      metalness: 0.05,
    });
    const ceilMesh = new THREE.Mesh(ceilGeo, ceilMat);
    ceilMesh.rotation.x = Math.PI / 2;
    ceilMesh.position.set(mapSize / 2, WALL_HEIGHT, mapSize / 2);
    scene.add(ceilMesh);

    // --- WALLS (InstancedMesh) ---
    const wallGeo = new THREE.BoxGeometry(1, WALL_HEIGHT, 1);
    const wallMat = new THREE.MeshStandardMaterial({
      map: wallFaceTex,
      roughness: 0.85,
      metalness: 0.1,
    });
    let wallInstanced: THREE.InstancedMesh | null = null;
    let builtMapRef: number[][] | null = null;

    const rebuildWalls = (map: number[][]) => {
      if (wallInstanced) {
        scene.remove(wallInstanced);
        wallInstanced.dispose();
        wallInstanced = null;
      }
      let count = 0;
      for (let y = 0; y < map.length; y++) {
        for (let x = 0; x < map[y].length; x++) {
          if (map[y][x] === 1) count++;
        }
      }
      if (count === 0) return;
      const mesh = new THREE.InstancedMesh(wallGeo, wallMat, count);
      const dummy = new THREE.Object3D();
      let idx = 0;
      for (let y = 0; y < map.length; y++) {
        for (let x = 0; x < map[y].length; x++) {
          if (map[y][x] === 1) {
            dummy.position.set(x + 0.5, WALL_HEIGHT / 2, y + 0.5);
            dummy.updateMatrix();
            mesh.setMatrixAt(idx++, dummy.matrix);
          }
        }
      }
      mesh.instanceMatrix.needsUpdate = true;
      scene.add(mesh);
      wallInstanced = mesh;
      builtMapRef = map;
    };

    // --- EXIT PORTAL & LOCKED GATE ---
    const exitGroup = new THREE.Group();
    const portalGeo = new THREE.TorusGeometry(0.42, 0.05, 12, 32);
    const portalMat = new THREE.MeshBasicMaterial({ color: 0x10b981 });
    const portalRing = new THREE.Mesh(portalGeo, portalMat);
    portalRing.position.y = 0.85;
    exitGroup.add(portalRing);

    const portalCoreGeo = new THREE.CircleGeometry(0.38, 24);
    const portalCoreMat = new THREE.MeshBasicMaterial({
      color: 0x34d399,
      transparent: true,
      opacity: 0.45,
      side: THREE.DoubleSide,
    });
    const portalCore = new THREE.Mesh(portalCoreGeo, portalCoreMat);
    portalCore.position.y = 0.85;
    exitGroup.add(portalCore);

    const exitLight = new THREE.PointLight(0x10b981, 3.0, 6.5, 1.5);
    exitLight.position.y = 0.9;
    exitGroup.add(exitLight);

    // Locked gate barrier mesh
    const gateGeo = new THREE.BoxGeometry(0.9, WALL_HEIGHT * 0.9, 0.14);
    const gateMat = new THREE.MeshStandardMaterial({
      color: 0x7f1d1d,
      emissive: 0x450a0a,
      roughness: 0.4,
      metalness: 0.7,
      transparent: true,
      opacity: 0.85,
    });
    const gateMesh = new THREE.Mesh(gateGeo, gateMat);
    gateMesh.position.y = WALL_HEIGHT * 0.45;
    exitGroup.add(gateMesh);

    scene.add(exitGroup);

    // --- DYNAMIC ENTITY POOLS ---
    const entityObjects = new Map<string, {
      obj: THREE.Object3D;
      type: Types.EntityType;
      light?: THREE.PointLight;
      lastOpen?: boolean;
    }>();

    const chestGeo = new THREE.BoxGeometry(0.48, 0.38, 0.48);
    const trailGroup = new THREE.Group();
    scene.add(trailGroup);

    const damageGroup = new THREE.Group();
    scene.add(damageGroup);
    const damageSprites = new Map<number, { sprite: THREE.Sprite; tex: THREE.CanvasTexture }>();

    // --- POINTER LOCK & MOUSE LOOK ---
    const handlePointerLockChange = () => {
      const locked = document.pointerLockElement === renderer.domElement;
      callbacksRef.current.onPointerLockChange(locked);
    };

    const handleMouseMove = (e: MouseEvent) => {
      if (document.pointerLockElement !== renderer.domElement) return;
      const sensitivity = 0.0022;
      callbacksRef.current.onLookDelta(e.movementX * sensitivity, -e.movementY * sensitivity);
    };

    const handleMouseDown = (e: MouseEvent) => {
      if (e.button !== 0) return;
      const st = latestStateRef.current;
      if (!st || st.isPaused || st.isGameOver || st.isVictory || st.activeChestId) return;

      if (document.pointerLockElement !== renderer.domElement) {
        renderer.domElement.requestPointerLock?.();
      } else {
        callbacksRef.current.onFirstPersonAction();
      }
    };

    document.addEventListener('pointerlockchange', handlePointerLockChange);
    window.addEventListener('mousemove', handleMouseMove);
    renderer.domElement.addEventListener('mousedown', handleMouseDown);

    // --- RESIZE ---
    const handleResize = () => {
      if (!container) return;
      const w = container.clientWidth;
      const h = Math.max(1, container.clientHeight);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h);
    };
    window.addEventListener('resize', handleResize);

    // --- RENDER LOOP ---
    let animId = 0;
    let bobPhase = 0;
    let lastRenderTime = performance.now();

    const animate = (now: number) => {
      animId = requestAnimationFrame(animate);
      const dt = Math.min(0.1, (now - lastRenderTime) / 1000);
      lastRenderTime = now;

      const state = latestStateRef.current;
      if (!state) return;

      // Rebuild walls if map changed
      if (builtMapRef !== state.map) {
        rebuildWalls(state.map);
      }

      const { player, entities } = state;

      // Head bobbing based on player velocity/sprint
      const isMovingKeys = false; // Subtle idle + sprint feel via time
      if (!state.isPaused && !state.isGameOver && !state.isVictory) {
        bobPhase += dt * (player.sprinting ? 12 : 6);
      }
      const bobOffset = Math.sin(bobPhase) * (player.sprinting ? 0.025 : 0.008);

      // Update Camera position & rotation
      camera.position.set(player.x, EYE_HEIGHT + bobOffset, player.y);
      const yaw = -player.dir - Math.PI / 2;
      camera.rotation.y = yaw;
      camera.rotation.x = pitchRef.current;

      // Update Player Aura & Flashlight
      playerAura.position.set(player.x, EYE_HEIGHT, player.y);
      flashlight.position.set(player.x, EYE_HEIGHT - 0.06, player.y);

      const forwardX = Math.cos(player.dir);
      const forwardZ = Math.sin(player.dir);
      const pitchSin = Math.sin(pitchRef.current);
      flashlightTarget.position.set(
        player.x + forwardX * 4,
        EYE_HEIGHT + pitchSin * 4,
        player.y + forwardZ * 4
      );
      flashlightTarget.updateMatrixWorld();

      const equippedFlashlight = player.inventory.find(
        i =>
          i.type === Types.ItemType.FLASHLIGHT &&
          (i.id === player.equippedLeftId || i.id === player.equippedRightId)
      );
      const hasBattery = (equippedFlashlight?.durability ?? 0) > 0;
      if (player.isFlashlightOn && equippedFlashlight && hasBattery) {
        const flicker =
          equippedFlashlight.durability! < 15 && Math.random() < 0.15 ? 1.5 : 7.5;
        flashlight.intensity = flicker;
      } else {
        flashlight.intensity = 0;
      }

      // Update Exit Portal / Gate
      exitGroup.position.set(state.exitX, 0, state.exitY);
      portalRing.rotation.y = now * 0.0015;
      portalCore.rotation.y = now * 0.0015;
      const exitGate = entities.find(e => e.type === Types.EntityType.EXIT_GATE);
      gateMesh.visible = !!exitGate;
      if (exitGate) {
        exitLight.color.setHex(0xef4444);
        portalMat.color.setHex(0xef4444);
        portalCoreMat.color.setHex(0xef4444);
      } else {
        exitLight.color.setHex(0x10b981);
        portalMat.color.setHex(0x10b981);
        portalCoreMat.color.setHex(0x34d399);
      }

      // Sync Entities
      const activeIds = new Set<string>();
      let closestHint: string | null = null;
      let closestHintDist = 2.0;

      for (const e of entities) {
        if (e.type === Types.EntityType.EXIT_GATE) continue;
        if ((e.type === Types.EntityType.MONSTER || e.type === Types.EntityType.BOSS) && (e.health ?? 0) <= 0) {
          continue;
        }
        activeIds.add(e.id);

        let entry = entityObjects.get(e.id);
        if (!entry) {
          if (e.type === Types.EntityType.CHEST) {
            const mat = new THREE.MeshStandardMaterial({
              map: e.data?.isOpen ? chestOpenTex : chestClosedTex,
              roughness: 0.7,
              metalness: 0.2,
            });
            const mesh = new THREE.Mesh(chestGeo, mat);
            const chestLight = new THREE.PointLight(0xf59e0b, e.data?.isOpen ? 0 : 1.0, 2.6, 2);
            chestLight.position.set(0, 0.45, 0);
            mesh.add(chestLight);
            scene.add(mesh);
            entry = { obj: mesh, type: e.type, light: chestLight, lastOpen: !!e.data?.isOpen };
          } else {
            const isBoss = e.type === Types.EntityType.BOSS;
            const mat = new THREE.SpriteMaterial({
              map: isBoss ? bossTex : monsterTex,
              transparent: true,
              alphaTest: 0.1,
            });
            const sprite = new THREE.Sprite(mat);
            const h = isBoss ? 1.45 : 1.05;
            sprite.scale.set(h * 0.9, h, 1);
            let bossLight: THREE.PointLight | undefined;
            if (isBoss) {
              bossLight = new THREE.PointLight(0xdc2626, 2.2, 5.5, 1.8);
              sprite.add(bossLight);
            }
            scene.add(sprite);
            entry = { obj: sprite, type: e.type, light: bossLight };
          }
          entityObjects.set(e.id, entry);
        }

        // Update position & visual state
        if (e.type === Types.EntityType.CHEST) {
          entry.obj.position.set(e.x, 0.19, e.y);
          const isOpen = !!e.data?.isOpen;
          if (entry.lastOpen !== isOpen) {
            const mat = (entry.obj as THREE.Mesh).material as THREE.MeshStandardMaterial;
            mat.map = isOpen ? chestOpenTex : chestClosedTex;
            mat.needsUpdate = true;
            if (entry.light) entry.light.intensity = isOpen ? 0 : 1.0;
            entry.lastOpen = isOpen;
          }
        } else {
          const isBoss = e.type === Types.EntityType.BOSS;
          const baseH = isBoss ? 0.72 : 0.52;
          const wobble = Math.sin(now * 0.008 + e.x) * 0.04;
          entry.obj.position.set(e.x, baseH + wobble, e.y);

          const mat = (entry.obj as THREE.Sprite).material as THREE.SpriteMaterial;
          if (e.data?.hitFlash && e.data.hitFlash > 0) {
            mat.color.setHex(0xff4444);
          } else {
            mat.color.setHex(0xffffff);
          }
        }

        // Check if player is aiming near Chest for prompt hint
        if (e.type === Types.EntityType.CHEST) {
          const dx = e.x - player.x;
          const dy = e.y - player.y;
          const dist = Math.sqrt(dx * dx + dy * dy);
          if (dist < closestHintDist) {
            const dot = (dx * forwardX + dy * forwardZ) / Math.max(0.001, dist);
            if (dot > 0.78) {
              closestHintDist = dist;
              closestHint = '[E / 点击] 打开补给箱';
            }
          }
        }
      }

      // Check Exit Gate hint
      if (exitGate) {
        const dx = exitGate.x - player.x;
        const dy = exitGate.y - player.y;
        const dist = Math.sqrt(dx * dx + dy * dy);
        if (dist < 2.0) {
          const dot = (dx * forwardX + dy * forwardZ) / Math.max(0.001, dist);
          if (dot > 0.75) {
            closestHint = '[E / 点击] 解锁虚空大门 (需2把钥匙)';
          }
        }
      }

      setAimTargetHint(prev => (prev === closestHint ? prev : closestHint));

      // Remove stale entities
      for (const [id, entry] of entityObjects.entries()) {
        if (!activeIds.has(id)) {
          scene.remove(entry.obj);
          if (entry.obj instanceof THREE.Mesh) {
            (entry.obj.material as THREE.Material).dispose();
          } else if (entry.obj instanceof THREE.Sprite) {
            entry.obj.material.dispose();
          }
          entityObjects.delete(id);
        }
      }

      // --- BULLET TRAILS ---
      while (trailGroup.children.length > 0) {
        const child = trailGroup.children[0] as THREE.Line;
        trailGroup.remove(child);
        child.geometry.dispose();
        (child.material as THREE.Material).dispose();
      }
      const activeTrails: BulletTrail3D[] = [];
      for (const t of bulletTrailsRef.current) {
        const elapsed = now - t.startTime;
        if (elapsed < t.duration) {
          activeTrails.push(t);
          const alpha = 1 - elapsed / t.duration;
          const pts = [
            new THREE.Vector3(t.x1, EYE_HEIGHT - 0.12, t.y1),
            new THREE.Vector3(t.x2, EYE_HEIGHT - 0.05, t.y2),
          ];
          const geo = new THREE.BufferGeometry().setFromPoints(pts);
          const mat = new THREE.LineBasicMaterial({
            color: t.color,
            transparent: true,
            opacity: alpha,
          });
          trailGroup.add(new THREE.Line(geo, mat));
        }
      }
      bulletTrailsRef.current = activeTrails;

      // --- FLOATING 3D DAMAGE NUMBERS ---
      const activeDmgIds = new Set<number>();
      for (const d of damageNumbersRef.current) {
        activeDmgIds.add(d.id);
        let entry = damageSprites.get(d.id);
        if (!entry) {
          const tex = createDamageSpriteTexture(d.value, d.color);
          const mat = new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: false });
          const sprite = new THREE.Sprite(mat);
          sprite.scale.set(0.65, 0.32, 1);
          damageGroup.add(sprite);
          entry = { sprite, tex };
          damageSprites.set(d.id, entry);
        }
        entry.sprite.position.set(d.x, 0.9 + (1 - d.life) * 0.55, d.y);
        (entry.sprite.material as THREE.SpriteMaterial).opacity = Math.max(0, d.life);
      }
      for (const [id, entry] of damageSprites.entries()) {
        if (!activeDmgIds.has(id)) {
          damageGroup.remove(entry.sprite);
          entry.sprite.material.dispose();
          entry.tex.dispose();
          damageSprites.delete(id);
        }
      }

      renderer.render(scene, camera);
    };

    animId = requestAnimationFrame(animate);

    return () => {
      cancelAnimationFrame(animId);
      document.removeEventListener('pointerlockchange', handlePointerLockChange);
      window.removeEventListener('mousemove', handleMouseMove);
      renderer.domElement.removeEventListener('mousedown', handleMouseDown);
      window.removeEventListener('resize', handleResize);
      if (document.pointerLockElement === renderer.domElement) {
        document.exitPointerLock?.();
      }
      if (wallInstanced) wallInstanced.dispose();
      wallGeo.dispose();
      wallMat.dispose();
      floorGeo.dispose();
      floorMat.dispose();
      ceilGeo.dispose();
      ceilMat.dispose();
      chestGeo.dispose();
      portalGeo.dispose();
      portalMat.dispose();
      portalCoreGeo.dispose();
      portalCoreMat.dispose();
      gateGeo.dispose();
      gateMat.dispose();
      [wallFaceTex, wallTopTex, floorTex, monsterTex, bossTex, chestClosedTex, chestOpenTex].forEach(t => t.dispose());
      renderer.dispose();
      if (renderer.domElement.parentNode === container) {
        container.removeChild(renderer.domElement);
      }
    };
  }, []);

  // Touch controls for mobile devices (left half = virtual joystick, right half = look + tap to shoot)
  const handleTouchStart = (e: React.TouchEvent) => {
    const ww = window.innerWidth;
    for (let i = 0; i < e.changedTouches.length; i++) {
      const t = e.changedTouches[i];
      if (t.clientX < ww * 0.45 && !touchMoveRef.current) {
        touchMoveRef.current = { id: t.identifier, startX: t.clientX, startY: t.clientY };
      } else if (!touchLookRef.current) {
        touchLookRef.current = { id: t.identifier, x: t.clientX, y: t.clientY };
      }
    }
  };

  const handleTouchMove = (e: React.TouchEvent) => {
    for (let i = 0; i < e.changedTouches.length; i++) {
      const t = e.changedTouches[i];
      if (touchMoveRef.current && t.identifier === touchMoveRef.current.id) {
        const dx = t.clientX - touchMoveRef.current.startX;
        const dy = t.clientY - touchMoveRef.current.startY;
        const dist = Math.sqrt(dx * dx + dy * dy);
        if (dist > 8) {
          onTouchMoveJoystick({ x: dx / Math.max(40, dist), y: dy / Math.max(40, dist) }, dist > 65);
        }
      } else if (touchLookRef.current && t.identifier === touchLookRef.current.id) {
        const dx = t.clientX - touchLookRef.current.x;
        const dy = t.clientY - touchLookRef.current.y;
        touchLookRef.current.x = t.clientX;
        touchLookRef.current.y = t.clientY;
        onLookDelta(dx * 0.005, -dy * 0.004);
      }
    }
  };

  const handleTouchEnd = (e: React.TouchEvent) => {
    for (let i = 0; i < e.changedTouches.length; i++) {
      const t = e.changedTouches[i];
      if (touchMoveRef.current && t.identifier === touchMoveRef.current.id) {
        touchMoveRef.current = null;
        onTouchMoveJoystick(null, false);
      } else if (touchLookRef.current && t.identifier === touchLookRef.current.id) {
        touchLookRef.current = null;
      }
    }
  };

  const showLockPrompt =
    !isPointerLocked &&
    !gameState.isPaused &&
    !gameState.isGameOver &&
    !gameState.isVictory &&
    !gameState.activeChestId;

  return (
    <div
      className="absolute inset-0 w-full h-full overflow-hidden touch-none"
      onTouchStart={handleTouchStart}
      onTouchMove={handleTouchMove}
      onTouchEnd={handleTouchEnd}
    >
      <div ref={containerRef} className="w-full h-full cursor-crosshair" />

      {/* CENTER CROSSHAIR */}
      {!gameState.activeChestId && !gameState.isPaused && !gameState.isGameOver && !gameState.isVictory && (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center z-10">
          <div className="relative flex items-center justify-center">
            <div
              className={`w-2 h-2 rounded-full border transition-transform ${
                aimTargetHint
                  ? 'border-amber-400 bg-amber-400/50 scale-150'
                  : 'border-white/70 bg-white/30'
              }`}
            />
            {aimTargetHint && (
              <div className="absolute top-6 whitespace-nowrap px-2.5 py-1 rounded bg-black/75 border border-amber-500/40 text-amber-300 text-xs font-mono tracking-wide">
                {aimTargetHint}
              </div>
            )}
          </div>
        </div>
      )}

      {/* POINTER LOCK PROMPT */}
      {showLockPrompt && (
        <div className="pointer-events-none absolute bottom-32 left-1/2 -translate-x-1/2 z-20 px-4 py-2 rounded-full bg-black/70 border border-zinc-700/80 text-zinc-300 text-xs tracking-wider backdrop-blur-sm">
          点击画面锁定第一人称视角 · WASD 移动 · 左键攻击/交互 · E 打开箱子 · F 手电 · R 换弹 · ESC 释放鼠标
        </div>
      )}
    </div>
  );
};
