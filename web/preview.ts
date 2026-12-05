import {
  BufferGeometry, DirectionalLight, Float32BufferAttribute, Group, HemisphereLight, Mesh,
  MeshStandardMaterial, OrthographicCamera, Scene, Vector3, WebGLRenderer,
} from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { type Artwork, colors, dimensions } from "./artwork.js";
import { buildMeshes } from "./mesh.js";

const angles = {
  isometric: [1, -1, 1],
  top: [0, -0.001, 1],
  front: [0, -1, 0],
  right: [1, 0, 0],
} as const;
export type PreviewAngle = keyof typeof angles;

export function buildPreviewModel(artwork: Artwork) {
  const { width_mm: width, height_mm: height, thickness_mm: thickness } = artwork.backing;
  const depth = thickness + dimensions(artwork).relief;
  const largest = Math.max(width, height, depth);
  const extent = [width / largest, height / largest, depth / largest];
  const group = new Group();
  const palette = colors(artwork);

  buildMeshes(artwork, true).forEach((mesh, index) => {
    const positions = new Float32Array(mesh.vertices.length * 3);
    mesh.vertices.forEach((point, vertex) => {
      for (let axis = 0; axis < 3; axis++) {
        positions[vertex * 3 + axis] = point[axis] / largest - extent[axis] / 2;
      }
    });
    const geometry = new BufferGeometry();
    geometry.setAttribute("position", new Float32BufferAttribute(positions, 3));
    geometry.setIndex(mesh.triangles.flat());
    const material = new MeshStandardMaterial({ color: palette[index], flatShading: true, roughness: 0.9 });
    group.add(new Mesh(geometry, material));
  });
  return { group, radius: Math.hypot(...extent) / 2 };
}

export class ReliefPreview {
  private readonly renderer: WebGLRenderer;
  private readonly scene = new Scene();
  private readonly camera = new OrthographicCamera(-1, 1, 1, -1, 0.05, 10);
  private readonly controls: OrbitControls;
  private model: Group | null = null;
  private radius = 0.7;

  constructor(private readonly canvas: HTMLCanvasElement) {
    const context = canvas.getContext("webgl2", { alpha: true, antialias: true });
    if (!context) throw new Error("This browser could not start a 3D preview.");
    this.renderer = new WebGLRenderer({ canvas, context, alpha: true, antialias: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.camera.up.set(0, 0, 1);
    this.camera.position.set(1, -1, 1).setLength(3);
    this.controls = new OrbitControls(this.camera, canvas);
    this.controls.minZoom = 0.35;
    this.controls.maxZoom = 16;
    this.controls.addEventListener("change", this.render);

    const key = new DirectionalLight(0xffffff, 1.8);
    key.position.set(-2, -3, 5);
    const fill = new DirectionalLight(0xe3ecff, 0.75);
    fill.position.set(4, 2, 2);
    this.scene.add(new HemisphereLight(0xffffff, 0xbfc9d8, 1.35), key, fill);

    canvas.addEventListener("keydown", event => this.handleKey(event));
    new ResizeObserver(() => this.resize()).observe(canvas);
  }

  setArtwork(artwork: Artwork, resetCamera: boolean): void {
    const { group, radius } = buildPreviewModel(artwork);
    if (this.model) {
      this.scene.remove(this.model);
      for (const part of this.model.children) {
        if (part instanceof Mesh) {
          part.geometry.dispose();
          part.material.dispose();
        }
      }
    }
    this.model = group;
    this.scene.add(group);
    this.radius = radius;
    if (resetCamera) this.lookFrom("isometric");
    this.resize();
  }

  lookFrom(angle: PreviewAngle): void {
    this.controls.target.set(0, 0, 0);
    this.camera.position.copy(new Vector3(...angles[angle])).setLength(3);
    this.camera.zoom = 1;
    this.camera.updateProjectionMatrix();
    this.controls.update();
    this.render();
  }

  zoomBy(factor: number): void {
    this.camera.zoom = Math.min(this.controls.maxZoom, Math.max(this.controls.minZoom, this.camera.zoom * factor));
    this.camera.updateProjectionMatrix();
    this.render();
  }

  private handleKey(event: KeyboardEvent): void {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const step = Math.PI / 16;
    switch (event.key) {
      case "ArrowLeft": this.controls.rotateLeft(step); break;
      case "ArrowRight": this.controls.rotateLeft(-step); break;
      case "ArrowUp": this.controls.rotateUp(step); break;
      case "ArrowDown": this.controls.rotateUp(-step); break;
      case "+":
      case "=": this.zoomBy(1.25); break;
      case "-": this.zoomBy(0.8); break;
      default: return;
    }
    event.preventDefault();
  }

  private resize(): void {
    const { clientWidth: width, clientHeight: height } = this.canvas;
    if (!width || !height) return;
    const aspect = width / height;
    const halfHeight = this.radius * 1.13 * Math.max(1, 1 / aspect);
    this.camera.left = -halfHeight * aspect;
    this.camera.right = halfHeight * aspect;
    this.camera.top = halfHeight;
    this.camera.bottom = -halfHeight;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(width, height, false);
    this.render();
  }

  private render = () => {
    if (this.canvas.clientWidth && this.canvas.clientHeight) this.renderer.render(this.scene, this.camera);
  };
}
