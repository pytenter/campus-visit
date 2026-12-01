import { useEffect, useMemo } from 'react';
import type { ThreeElements } from '@react-three/fiber';
import { CanvasTexture, SRGBColorSpace } from 'three';

interface SceneLabelProps {
  children: string | number;
  position?: ThreeElements['mesh']['position'];
  rotation?: ThreeElements['mesh']['rotation'];
  fontSize: number;
  color: string;
  anchorX?: 'left' | 'center' | 'right';
  anchorY?: 'top' | 'middle' | 'bottom';
  outlineColor?: string;
  outlineWidth?: number;
  lineHeight?: number;
}

/** Local canvas text keeps scene signs available when the classroom has no Internet. */
export function SceneLabel({ children, position, rotation, fontSize, color, anchorX = 'center',
  anchorY = 'middle', outlineColor, outlineWidth = 0, lineHeight = 1.15 }: SceneLabelProps) {
  const { texture, width, height } = useMemo(() => {
    const canvas = document.createElement('canvas');
    const context = canvas.getContext('2d');
    const texture = new CanvasTexture(canvas);
    texture.colorSpace = SRGBColorSpace;
    if (!context) return { texture, width: 1, height: 1 };
    const pixels = 60;
    const font = `650 ${pixels}px "Microsoft YaHei", "PingFang SC", sans-serif`;
    const padding = 8;
    const lines = String(children).split('\n');
    context.font = font;
    canvas.width = Math.ceil(Math.max(...lines.map((line) => context.measureText(line).width)) + 2 * padding);
    canvas.height = Math.ceil(lines.length * pixels * lineHeight + 2 * padding);
    context.font = font;
    context.textAlign = anchorX;
    context.textBaseline = 'middle';
    context.fillStyle = color;
    context.strokeStyle = outlineColor ?? '#101819';
    context.lineWidth = outlineWidth * pixels / fontSize;
    context.lineJoin = 'round';
    const x = anchorX === 'left' ? padding : anchorX === 'right' ? canvas.width - padding : canvas.width / 2;
    lines.forEach((line, index) => {
      const y = padding + (index + 0.5) * pixels * lineHeight;
      if (outlineWidth > 0) context.strokeText(line, x, y);
      context.fillText(line, x, y);
    });
    return { texture, width: canvas.width * fontSize / pixels, height: canvas.height * fontSize / pixels };
  }, [anchorX, children, color, fontSize, lineHeight, outlineColor, outlineWidth]);
  useEffect(() => () => texture.dispose(), [texture]);

  return (
    <group position={position} rotation={rotation}>
      <mesh position={[anchorX === 'left' ? width / 2 : anchorX === 'right' ? -width / 2 : 0,
        anchorY === 'bottom' ? height / 2 : anchorY === 'top' ? -height / 2 : 0, 0]}>
        <planeGeometry args={[width, height]} />
        <meshBasicMaterial map={texture} transparent depthWrite={false} toneMapped={false} />
      </mesh>
    </group>
  );
}
