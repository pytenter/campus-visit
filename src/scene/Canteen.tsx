import { useMemo, useRef } from 'react';
import { Billboard } from '@react-three/drei';
import { SceneLabel } from './SceneLabel';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import type { HeatmapCell, WindowRuntimeStats } from '../simulation/stats';
import type { CanteenLayout, Seat, ServiceWindow } from '../simulation/layout';
import { InstancedFloor } from './instanced/InstancedFloor';
import { InstancedWalls } from './instanced/InstancedWalls';

interface CanteenProps {
  layout: CanteenLayout;
  queueLengths: number[];
  perWindow: WindowRuntimeStats[];
  heatmap: HeatmapCell[];
  showHeatmap: boolean;
  warningThreshold: number;
  recommendedWindow?: number;
}

const CHAIR_FREE = new THREE.Color('#A07040');
const CHAIR_OCCUPIED = new THREE.Color('#66BB6A');

/** 渲染单个座位，并根据占用状态动态改变颜色。 */
function ChairMesh({ seat }: { seat: Seat }) {
  const padRef = useRef<THREE.Mesh>(null);

  useFrame(() => {
    if (!padRef.current) return;
    (padRef.current.material as THREE.MeshStandardMaterial).color.copy(
      seat.occupied ? CHAIR_OCCUPIED : CHAIR_FREE,
    );
  });

  const { x, z } = seat.position;
  return (
    <group position={[x, 0, z]}>
      <mesh ref={padRef} position={[0, 0.42, 0]} castShadow receiveShadow>
        <boxGeometry args={[0.36, 0.06, 0.36]} />
        <meshStandardMaterial color="#A07040" />
      </mesh>
      {[
        [-0.14, -0.14],
        [0.14, -0.14],
        [-0.14, 0.14],
        [0.14, 0.14],
      ].map(([legX, legZ]) => (
        <mesh key={`${legX}-${legZ}`} position={[legX, 0.2, legZ]} castShadow>
          <boxGeometry args={[0.05, 0.42, 0.05]} />
          <meshStandardMaterial color="#6B4423" />
        </mesh>
      ))}
    </group>
  );
}

/** 渲染一张餐桌模型，用于组织座位区域。 */
function TableMesh({ x, z }: { x: number; z: number }) {
  return (
    <group position={[x, 0, z]}>
      <mesh position={[0, 0.46, 0]} castShadow receiveShadow>
        <boxGeometry args={[0.72, 0.08, 0.72]} />
        <meshStandardMaterial color="#C4A882" />
      </mesh>
      {[
        [-0.28, -0.28],
        [0.28, -0.28],
        [-0.28, 0.28],
        [0.28, 0.28],
      ].map(([legX, legZ]) => (
        <mesh key={`${legX}-${legZ}`} position={[legX, 0.22, legZ]} castShadow>
          <boxGeometry args={[0.07, 0.44, 0.07]} />
          <meshStandardMaterial color="#6B4423" />
        </mesh>
      ))}
    </group>
  );
}

/** 渲染单个服务窗口，包括窗口牌和排队人数标签。 */
function ServiceWindowMesh({
  win,
  queueLength,
  recommended,
}: {
  win: ServiceWindow;
  queueLength: number;
  recommended: boolean;
}) {
  const signColors = [
    '#C94C4C',
    '#3D7FBF',
    '#4C9A72',
    '#D7C66A',
    '#8A6FB0',
    '#D8893A',
    '#5EA8A7',
    '#C65A8D',
  ];

  return (
    <group>
      <mesh position={[win.position.x, 0.5, win.position.z]} castShadow>
        <boxGeometry args={[1.5, 1, 1]} />
        <meshStandardMaterial color="#7C4F31" />
      </mesh>
      <mesh position={[win.position.x, 1.3, win.position.z]} castShadow>
        <boxGeometry args={[1.25, 0.38, 0.1]} />
        <meshStandardMaterial color={win.preorderOnly ? '#72C9B8' : signColors[win.id % signColors.length]} />
      </mesh>
      <SceneLabel
        position={[win.position.x, 1.56, win.position.z - 0.1]}
        fontSize={0.32}
        color="#FFFFFF"
        anchorX="center"
        anchorY="middle"
        outlineColor="#1B1B1B"
        outlineWidth={0.01}
      >
        {win.id + 1}
      </SceneLabel>
      <SceneLabel
        position={[win.position.x + 0.1, 1.08, win.position.z - 0.52]}
        fontSize={0.16}
        color="#F7F2E8"
        anchorX="center"
        anchorY="middle"
        outlineColor="#11181C"
        outlineWidth={0.006}
      >
        {win.preorderOnly ? '预点单专窗' : win.category}
      </SceneLabel>
      <SceneLabel
        position={[win.queueStart.x + 0.8, 0.08, win.queueStart.z - 0.42]}
        rotation={[-Math.PI / 2, 0, 0]}
        fontSize={0.36}
        color="#11181C"
        anchorX="center"
        anchorY="middle"
      >
        {`队列 ${queueLength}`}
      </SceneLabel>
      <mesh position={[win.queueStart.x + 4.8, 0.025, win.queueStart.z]} rotation={[-Math.PI / 2, 0, 0]}>
        <planeGeometry args={[10, 0.72]} />
        <meshStandardMaterial color={recommended ? '#AFEDC4' : '#E8E3D5'} transparent opacity={recommended ? 0.5 : 0.18} emissive="#29302C" emissiveIntensity={0.08} />
      </mesh>
      {recommended && <SceneLabel position={[win.position.x, 2.05, win.position.z - 0.1]} fontSize={0.3} color="#AFEDC4" outlineWidth={0.015}>候选较快</SceneLabel>}
    </group>
  );
}

/** 渲染单个热力图单元格，颜色和闪烁反映拥堵强度。 */
function HeatmapCellMesh({ cell }: { cell: HeatmapCell }) {
  const materialRef = useRef<THREE.MeshBasicMaterial>(null);
  const meshRef = useRef<THREE.Mesh>(null);
  const level = cell.normalized > 0.7 ? 'high' : cell.normalized > 0.34 ? 'medium' : 'low';
  const color = level === 'high'
    ? '#FF4B3E'
    : level === 'medium'
      ? '#FFB13D'
      : '#33C7D6';

  useFrame(({ clock }) => {
    const pulse = (Math.sin(clock.elapsedTime * (level === 'high' ? 4.2 : 2.1) + cell.x * 0.13 + cell.z * 0.07) + 1) / 2;
    if (materialRef.current) {
      const base = level === 'high' ? 0.28 : level === 'medium' ? 0.18 : 0.08;
      materialRef.current.opacity = base + pulse * (level === 'high' ? 0.25 : level === 'medium' ? 0.14 : 0.06);
    }
    if (meshRef.current) {
      const scale = 1 + pulse * (level === 'high' ? 0.16 : level === 'medium' ? 0.08 : 0.02);
      meshRef.current.scale.set(scale, scale, 1);
    }
  });

  return (
    <mesh
      ref={meshRef}
      position={[cell.x, 0.045, cell.z]}
      rotation={[-Math.PI / 2, 0, 0]}
    >
      <planeGeometry args={[1.08, 1.08]} />
      <meshBasicMaterial
        ref={materialRef}
        color={color}
        transparent
        opacity={0.12}
        depthWrite={false}
        blending={THREE.AdditiveBlending}
      />
    </mesh>
  );
}

/** 将热力图数据转为可见单元格并渲染到场景中。 */
function HeatmapLayer({ cells }: { cells: HeatmapCell[] }) {
  const visibleCells = useMemo(
    () => cells
      .filter((cell) => cell.normalized >= 0.035)
      .sort((a, b) => b.normalized - a.normalized)
      .slice(0, 260),
    [cells],
  );

  return (
    <group>
      {visibleCells.map((cell) => (
        <HeatmapCellMesh key={`${cell.x}-${cell.z}`} cell={cell} />
      ))}
    </group>
  );
}

/** 在拥堵窗口位置渲染提示标记，突出队列压力。 */
function CongestionMarker({
  win,
  stat,
}: {
  win: ServiceWindow;
  stat: WindowRuntimeStats;
}) {
  const ringRef = useRef<THREE.Mesh>(null);
  const materialRef = useRef<THREE.MeshBasicMaterial>(null);
  useFrame(({ clock }) => {
    const pulse = (Math.sin(clock.elapsedTime * 4.4 + win.id) + 1) / 2;
    if (ringRef.current) {
      const scale = 1 + pulse * 0.42;
      ringRef.current.scale.set(scale, scale, scale);
    }
    if (materialRef.current) {
      materialRef.current.opacity = 0.24 + pulse * 0.32;
    }
  });

  const x = win.queueStart.x + win.queueDirection.x * 2.2;
  const z = win.queueStart.z + win.queueDirection.z * 2.2;

  return (
    <group position={[x, 0, z]}>
      <mesh ref={ringRef} position={[0, 0.07, 0]} rotation={[-Math.PI / 2, 0, 0]}>
        <ringGeometry args={[0.95, 1.24, 48]} />
        <meshBasicMaterial ref={materialRef} color="#FF4B3E" transparent depthWrite={false} blending={THREE.AdditiveBlending} />
      </mesh>
      <Billboard position={[0, 2.4, 0]}>
        <mesh position={[0, 0, -0.02]}>
          <planeGeometry args={[3.25, 1.45]} />
          <meshBasicMaterial color="#1B0808" transparent opacity={0.82} depthWrite={false} />
        </mesh>
        <SceneLabel fontSize={0.22} color="#FFE7E3" anchorX="center" anchorY="middle" lineHeight={1.18}>
          {`${win.id + 1} 号窗排队较长\n当前 ${stat.queueLength} 人`}
        </SceneLabel>
      </Billboard>
    </group>
  );
}

/** 渲染 3D 实体拱门（包含左右柱子、横梁及发光指示灯带） */
function GateArch({ x, z, color, glowColor }: { x: number; z: number; color: string; glowColor: string }) {
  return (
    <group position={[x, 0, z]}>
      {/* 左门柱 */}
      <mesh position={[-2, 1.5, 0]} castShadow>
        <boxGeometry args={[1, 3, 1]} />
        <meshStandardMaterial color={color} roughness={0.8} />
      </mesh>
      {/* 右门柱 */}
      <mesh position={[2, 1.5, 0]} castShadow>
        <boxGeometry args={[1, 3, 1]} />
        <meshStandardMaterial color={color} roughness={0.8} />
      </mesh>
      {/* 顶部主横梁 */}
      <mesh position={[0, 3.25, 0]} castShadow>
        <boxGeometry args={[5, 0.5, 1]} />
        <meshStandardMaterial color={color} roughness={0.8} />
      </mesh>
      {/* 横梁上的发光科技灯带（稍微大一圈包裹住横梁） */}
      <mesh position={[0, 3.25, 0]}>
        <boxGeometry args={[5.05, 0.15, 1.05]} />
        <meshStandardMaterial color={glowColor} emissive={glowColor} emissiveIntensity={0.8} />
      </mesh>
    </group>
  );
}

/** 渲染场景标签和入口出口提示文字。 */
function CampusLabels({ layout }: { layout: CanteenLayout }) {
  const textRot = [-Math.PI / 2, 0, Math.PI] as [number, number, number];

  return (
    <group>
      <SceneLabel
        position={[layout.width / 2, 0.09, layout.depth - 1.15]}
        rotation={textRot}
        fontSize={0.62}
        color="#72B8FF"
        anchorX="center"
        anchorY="middle"
      >
        明湖食堂模拟场景
      </SceneLabel>
      <SceneLabel
        position={[layout.entrance.x, 0.11, layout.entrance.z + 1.35]}
        rotation={textRot}
        fontSize={0.42}
        color="#BEE6FF"
        anchorX="center"
        anchorY="middle"
      >
        入口
      </SceneLabel>
      <SceneLabel
        position={[layout.exit.x, 0.11, layout.exit.z - 1.35]}
        rotation={textRot}
        fontSize={0.42}
        color="#C8F6D9"
        anchorX="center"
        anchorY="middle"
      >
        出口
      </SceneLabel>
      <SceneLabel
        position={[layout.width * 0.72, 0.1, 1.1]}
        rotation={textRot}
        fontSize={0.36}
        color="#B9C4BF"
        anchorX="center"
        anchorY="middle"
      >
        就餐座位区
      </SceneLabel>
    </group>
  );
}

/** 组合整个食堂场景：地面、墙体、窗口、座椅、热力图和拥堵标记。 */
export function Canteen({
  layout,
  queueLengths,
  perWindow,
  heatmap,
  showHeatmap,
  warningThreshold,
  recommendedWindow,
}: CanteenProps) {
  const { width, depth } = layout;

  const tablePositions = useMemo(() => {
    const grouped = new Map<number, Seat[]>();
    for (const seat of layout.seats) {
      const key = Math.round(seat.position.x * 10) / 10;
      const seats = grouped.get(key) ?? [];
      seats.push(seat);
      grouped.set(key, seats);
    }

    const positions: { x: number; z: number }[] = [];
    for (const seats of grouped.values()) {
      const sorted = seats.slice().sort((a, b) => a.position.z - b.position.z);
      for (let i = 0; i < sorted.length - 1; i += 2) {
        positions.push({
          x: sorted[i].position.x,
          z: (sorted[i].position.z + sorted[i + 1].position.z) / 2,
        });
      }
    }
    return positions;
  }, [layout]);

  const congestedWindows = useMemo(() => perWindow
    .filter((stat) => stat.queueLength >= warningThreshold)
    .sort((a, b) => b.queueLength - a.queueLength)
    .slice(0, 2), [perWindow, warningThreshold]);

  return (
    <group>
      <InstancedFloor width={width} depth={depth} />
      <InstancedWalls width={width} depth={depth} />
      <CampusLabels layout={layout} />
      
      <GateArch x={layout.entrance.x} z={-1} color="#2A241F" glowColor="#E8874D" />
      
      <GateArch x={layout.exit.x} z={layout.depth} color="#1C242A" glowColor="#4B8FD6" />


      {showHeatmap && <HeatmapLayer cells={heatmap} />}

      <mesh position={[layout.entrance.x, 0.04, layout.entrance.z + 0.7]} rotation={[-Math.PI / 2, 0, 0]}>
        <planeGeometry args={[4, 1.4]} />
        <meshStandardMaterial color="#4B8FD6" transparent opacity={0.32} emissive="#173D66" emissiveIntensity={0.28} />
      </mesh>
      <mesh position={[layout.exit.x, 0.04, layout.exit.z - 0.7]} rotation={[-Math.PI / 2, 0, 0]}>
        <planeGeometry args={[4, 1.4]} />
        <meshStandardMaterial color="#4C9A72" transparent opacity={0.28} emissive="#1D5236" emissiveIntensity={0.18} />
      </mesh>

      {layout.windows.map((win) => (
        <ServiceWindowMesh
          key={`window-${win.id}`}
          win={win}
          queueLength={queueLengths[win.id] ?? 0}
          recommended={recommendedWindow === win.id}
        />
      ))}

      {congestedWindows.map((stat) => {
        const win = layout.windows[stat.id];
        return win ? <CongestionMarker key={`congested-${stat.id}`} win={win} stat={stat} /> : null;
      })}

      {tablePositions.map((pos, i) => (
        <TableMesh key={`table-${i}`} x={pos.x} z={pos.z} />
      ))}

      {layout.seats.map((seat) => (
        <ChairMesh key={seat.id} seat={seat} />
      ))}
    </group>
  );
}
