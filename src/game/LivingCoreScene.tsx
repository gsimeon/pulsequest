import { Float, Sparkles } from "@react-three/drei";
import { Canvas, useFrame, useThree } from "@react-three/fiber";
import { useEffect, useRef } from "react";
import type { Group, Mesh, MeshStandardMaterial } from "three";
import {
  advanceMission,
  MAX_MISSION_DELTA_SECONDS,
  type MissionState
} from "./MissionState";

interface LivingCoreSceneProps {
  mission: MissionState;
  chargeInputActive: boolean;
  reducedMotion: boolean;
  onMissionChange: (mission: MissionState) => void;
}

interface CoreModelProps {
  energy: number;
  chargeInputActive: boolean;
  reducedMotion: boolean;
}

function CoreModel({ energy, chargeInputActive, reducedMotion }: CoreModelProps) {
  const core = useRef<Group>(null);
  const material = useRef<MeshStandardMaterial>(null);
  const innerRing = useRef<Mesh>(null);
  const outerRing = useRef<Mesh>(null);
  const invalidate = useThree((state) => state.invalidate);

  useEffect(() => {
    if (!reducedMotion) return;
    const stage = energy >= 1 ? 3 : energy >= 2 / 3 ? 2 : energy >= 1 / 3 ? 1 : 0;
    core.current?.scale.setScalar(1 + energy * 0.08);
    if (material.current) {
      material.current.emissiveIntensity = 0.22 + energy * 0.65;
      material.current.emissive.set(
        stage >= 3 ? "#ffd89a" : stage >= 2 ? "#efb96f" : stage >= 1 ? "#d9a866" : "#c1a5cc"
      );
    }
    invalidate();
  }, [energy, reducedMotion, invalidate]);

  useFrame((_, delta) => {
    if (reducedMotion) return;

    const boundedDelta = Math.min(delta, MAX_MISSION_DELTA_SECONDS);
    const smoothing = 1 - Math.exp(-boundedDelta * 2.5);
    const targetScale = 1 + energy * 0.08;
    const targetGlow = 0.22 + energy * 0.65 + (chargeInputActive ? 0.2 : 0);
    const stage = energy >= 1 ? 3 : energy >= 2 / 3 ? 2 : energy >= 1 / 3 ? 1 : 0;

    if (core.current) {
      const currentScale = core.current.scale.x;
      core.current.scale.setScalar(currentScale + (targetScale - currentScale) * smoothing);
      if (chargeInputActive) core.current.rotation.y += boundedDelta * 0.16;
    }

    if (material.current) {
      material.current.emissiveIntensity +=
        (targetGlow - material.current.emissiveIntensity) * smoothing;
      material.current.emissive.set(
        stage >= 3 ? "#ffd89a" : stage >= 2 ? "#efb96f" : stage >= 1 ? "#d9a866" : "#c1a5cc"
      );
    }

    if (innerRing.current && chargeInputActive) {
      innerRing.current.rotation.z += boundedDelta * 0.12;
    }
    if (outerRing.current && chargeInputActive) {
      outerRing.current.rotation.z -= boundedDelta * 0.07;
    }
  });

  return (
    <group>
      <Float
        speed={reducedMotion ? 0 : chargeInputActive ? 0.45 : 0.12}
        rotationIntensity={reducedMotion ? 0 : chargeInputActive ? 0.08 : 0.015}
        floatIntensity={reducedMotion ? 0 : chargeInputActive ? 0.12 : 0.025}
      >
        <group ref={core} position={[0, 0.28, 0]}>
          <mesh>
            <icosahedronGeometry args={[0.72, 1]} />
            <meshStandardMaterial
              ref={material}
              color="#f6dca5"
              emissive="#e8a65d"
              emissiveIntensity={0.22}
              roughness={0.28}
              metalness={0.08}
            />
          </mesh>
          <mesh scale={1.16}>
            <icosahedronGeometry args={[0.72, 1]} />
            <meshBasicMaterial color="#aa9cff" wireframe transparent opacity={0.34} />
          </mesh>
          <mesh scale={0.48}>
            <sphereGeometry args={[0.72, 24, 24]} />
            <meshBasicMaterial color="#fff4d6" />
          </mesh>
        </group>
      </Float>

      <mesh ref={innerRing} rotation={[Math.PI / 2.8, 0, 0]} position={[0, 0.05, 0]}>
        <torusGeometry args={[1.2, 0.018, 8, 96]} />
        <meshBasicMaterial color="#a799f4" transparent opacity={chargeInputActive ? 0.8 : 0.35} />
      </mesh>
      <mesh ref={outerRing} rotation={[Math.PI / 2.35, 0, 0]} position={[0, 0.05, 0]}>
        <torusGeometry args={[1.42, 0.012, 8, 96]} />
        <meshBasicMaterial color="#d3a66f" transparent opacity={chargeInputActive ? 0.68 : 0.24} />
      </mesh>

      {!reducedMotion && (
        <Sparkles
          count={chargeInputActive ? 18 : 6}
          scale={[4.4, 2.4, 3.2]}
          size={2}
          speed={chargeInputActive ? 0.25 : 0.08}
          color="#c0b5ff"
        />
      )}

      <mesh position={[0, -1.02, 0]} receiveShadow>
        <cylinderGeometry args={[1.1, 1.45, 0.22, 64]} />
        <meshBasicMaterial color="#e5e0f7" />
      </mesh>
      <mesh position={[0, -1.14, 0]}>
        <torusGeometry args={[1.22, 0.025, 8, 64]} />
        <meshBasicMaterial color="#b4a8f3" transparent opacity={0.7} />
      </mesh>
    </group>
  );
}

function MissionProgress({
  mission,
  chargeInputActive,
  reducedMotion,
  onMissionChange
}: LivingCoreSceneProps) {
  const missionRef = useRef(mission);
  const uiElapsed = useRef(0);
  missionRef.current = mission;

  useFrame((state, delta) => {
    const previous = missionRef.current;
    const next = advanceMission(previous, delta, chargeInputActive);
    if (next === previous) {
      if (chargeInputActive) state.invalidate();
      return;
    }

    missionRef.current = next;
    uiElapsed.current += Math.min(delta, MAX_MISSION_DELTA_SECONDS);
    if (next.phase !== previous.phase || uiElapsed.current >= 0.1) {
      uiElapsed.current = 0;
      onMissionChange(next);
    }
    if (next.phase === "playing" && chargeInputActive) state.invalidate();
  });

  return (
    <CoreModel
      energy={mission.energy}
      chargeInputActive={chargeInputActive}
      reducedMotion={reducedMotion}
    />
  );
}

export default function LivingCoreScene(props: LivingCoreSceneProps) {
  return (
    <div
      className="core-canvas"
      role="img"
      aria-label="The Living Energy Core rests in a quiet sanctuary and brightens as mission energy builds."
    >
      <Canvas
        dpr={[1, 1.5]}
        camera={{ position: [0, 1.2, 5.2], fov: 40 }}
        frameloop={props.reducedMotion ? "demand" : "always"}
        fallback={<p className="canvas-fallback">3D view is unavailable. Use the mission controls below.</p>}
      >
        <ambientLight intensity={0.8} />
        <directionalLight position={[3, 5, 4]} intensity={1.35} color="#fff3dc" />
        <pointLight position={[-2, 1.4, -1]} intensity={0.8} color="#aaa0ff" />
        <MissionProgress {...props} />
      </Canvas>
    </div>
  );
}
