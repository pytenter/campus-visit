export type CameraViewMode = 'overview' | 'queue' | 'seating' | 'entrance' | 'cruise';

export interface CameraPose {
  position: [number, number, number];
  target: [number, number, number];
}

/** 平滑缓动函数，用于相机过渡时生成更自然的运动。 */
export function easeInOutCubic(t: number): number {
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
}

/** 根据视角类型和场景尺寸返回标准相机位置与目标。 */
export function getCameraPose(mode: Exclude<CameraViewMode, 'cruise'>, width: number, depth: number): CameraPose {
  const cx = width / 2;
  const cz = depth / 2;

  switch (mode) {
    case 'queue':
      return {
        position: [cx + 3, 12.5, -5.5],
        target: [7.2, 0.1, cz],
      };

    case 'seating':
      return {
        position: [width + 2, 13.5, -3.2],
        target: [width * 0.72, 0.1, depth * 0.45],
      };

    case 'entrance':
      return {
        position: [cx, 10.5, -13],
        target: [cx, 0.1, 2.2],
      };

    case 'overview':
    default:
      return {
        position: [cx, 22, -12],
        target: [cx, 0, cz],
      };
  }
}

/** 生成开场镜头的初始位置，用于应用启动时的漫游动画。 */
export function getIntroPose(width: number, depth: number): CameraPose {
  return {
    position: [width / 2 - 10, 9.5, -34],
    target: [width / 2, 0, depth / 2],
  };
}
