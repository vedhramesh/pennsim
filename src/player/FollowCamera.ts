import { surfaceAt } from '../world/terrain';
// Third-person orbit camera that pulls in when something is between it and the player.
import * as THREE from 'three';
import type { CollisionWorld } from '../physics/CollisionWorld';

export class FollowCamera {
  yaw = 0; // radians; camera looks along (-sin yaw, ?, -cos yaw)
  pitch = 0.28;
  distance = 5.6;
  minDist = 2.2;
  maxDist = 11;
  /** 0..1: flying, the camera hangs further back so you see where you're going */
  fly = 0;
  private cur = 5.6;
  private target = new THREE.Vector3();
  private dir = new THREE.Vector3();

  constructor(readonly camera: THREE.PerspectiveCamera, private world: CollisionWorld) {}

  look(dx: number, dy: number): void {
    this.yaw -= dx * 0.0042;
    this.pitch = Math.max(-0.35, Math.min(1.25, this.pitch + dy * 0.0035));
  }

  zoom(steps: number): void {
    this.distance = Math.max(this.minDist, Math.min(this.maxDist, this.distance * Math.pow(1.12, steps)));
  }

  /** forward direction on the ground plane (where W walks) */
  forward(out: THREE.Vector3): THREE.Vector3 {
    return out.set(-Math.sin(this.yaw), 0, -Math.cos(this.yaw));
  }

  update(dt: number, feet: THREE.Vector3): void {
    this.target.set(feet.x, feet.y + 1.55, feet.z);
    // direction from target to camera
    this.dir.set(Math.sin(this.yaw) * Math.cos(this.pitch), Math.sin(this.pitch), Math.cos(this.yaw) * Math.cos(this.pitch));
    const want = this.distance * (1 + 0.7 * this.fly);
    const hit = this.world.raycast(this.target, this.dir, want + 0.4);
    const allowed = Math.max(0.6, Math.min(want, hit - 0.35));
    // snap in fast, ease out slowly
    this.cur = allowed < this.cur ? allowed : this.cur + (allowed - this.cur) * (1 - Math.exp(-3 * dt));
    const p = this.camera.position.copy(this.target).addScaledVector(this.dir, this.cur);
    const gy = surfaceAt(p.x, p.z, feet.y + 0.1) + 0.35;
    if (p.y < gy) p.y = gy;
    this.camera.lookAt(this.target);
  }
}
