// The player: a skinned human (Human.ts) plus a soft blob under the feet that only shows when real
// sun shadows are off (or the sun is down).
import * as THREE from 'three';
import { makeBlobShadowMaterial, U } from '../render/materials';
import { castShadows } from '../render/shadows';
import { Human, type OutfitId, type Style } from './Human';

export class Character {
  readonly root = new THREE.Group();
  readonly human: Human;
  private shadow: THREE.Mesh;

  constructor(outfit: OutfitId = 'quarterzip', skin = 2, style?: Style) {
    this.human = new Human(outfit, skin, undefined, style);
    this.root.add(this.human.root);
    castShadows(this.human.root);
    const sh = new THREE.PlaneGeometry(1.1, 1.1);
    sh.rotateX(-Math.PI / 2);
    this.shadow = new THREE.Mesh(sh, makeBlobShadowMaterial());
    this.shadow.renderOrder = 2;
  }

  get shadowMesh(): THREE.Mesh {
    return this.shadow;
  }

  setLook(outfit: OutfitId, skin: number, style?: Style): void {
    this.human.setLook(outfit, skin, style);
  }

  /** speed in m/s; grounded flag; groundY = surface under the player (for the blob shadow). */
  private lastYaw = 0;
  animate(dt: number, speed: number, grounded: boolean, vy: number, groundY: number): void {
    // how fast we're turning (for leaning into turns)
    let dy = this.root.rotation.y - this.lastYaw;
    while (dy > Math.PI) dy -= Math.PI * 2;
    while (dy < -Math.PI) dy += Math.PI * 2;
    this.lastYaw = this.root.rotation.y;
    const yawRate = dt > 0 ? dy / dt : 0;
    this.human.animate(dt, speed, grounded, vy, yawRate);
    this.shadow.visible = U.uShadowOn.value < 0.5;
    this.shadow.position.set(this.root.position.x, groundY + 0.04, this.root.position.z);
    const h = Math.max(0, this.root.position.y - groundY);
    const sc = Math.max(0.4, 1 - h * 0.15);
    this.shadow.scale.set(sc * 0.8, 1, sc * 0.8);
  }
}
