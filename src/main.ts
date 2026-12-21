import * as THREE from "three";

// Placeholder scene: a felt table viewed from the south seat.
// The real table, cards and animation come in step 4.
const canvas = document.querySelector<HTMLCanvasElement>("#table")!;
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x101814);

const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 100);
camera.position.set(0, 7, 8);
camera.lookAt(0, 0, 0);

const felt = new THREE.Mesh(
  new THREE.CylinderGeometry(5, 5, 0.3, 64),
  new THREE.MeshStandardMaterial({ color: 0x1f6b45, roughness: 0.9 }),
);
scene.add(felt);

scene.add(new THREE.HemisphereLight(0xffffff, 0x223322, 1.2));
const lamp = new THREE.DirectionalLight(0xffffff, 1.5);
lamp.position.set(2, 8, 3);
scene.add(lamp);

function resize(): void {
  const { clientWidth: w, clientHeight: h } = canvas;
  renderer.setSize(w, h, false);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
}

window.addEventListener("resize", resize);
resize();
renderer.setAnimationLoop(() => renderer.render(scene, camera));
