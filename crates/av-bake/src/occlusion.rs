//! Finite-radius, cosine-weighted self-occlusion. Keep structures independent
//! so peeling or exploding a layer cannot leave another layer's shadow behind.
use crate::shard::IndexedMesh;
use glam::Vec3;

const REACH: f32 = 0.024;
const BIAS: f32 = 0.00015;
const RAYS: usize = 12;

struct Triangle {
    a: Vec3,
    ab: Vec3,
    ac: Vec3,
}
impl Triangle {
    fn distance(&self, origin: Vec3, ray: Vec3, bias: f32) -> Option<f32> {
        let p = ray.cross(self.ac);
        let det = self.ab.dot(p);
        if det.abs() < 1e-12 {
            return None;
        }
        let delta = origin - self.a;
        let u = delta.dot(p) / det;
        if !(0.0..=1.0).contains(&u) {
            return None;
        }
        let q = delta.cross(self.ab);
        let v = ray.dot(q) / det;
        if v < 0. || u + v > 1. {
            return None;
        }
        let distance = self.ac.dot(q) / det;
        (distance > bias).then_some(distance)
    }
}

struct Node {
    lo: Vec3,
    hi: Vec3,
    children: Option<Box<[Node; 2]>>,
}
impl Node {
    fn build(faces: &mut [Triangle]) -> Self {
        let mut lo = Vec3::splat(f32::INFINITY);
        let mut hi = -lo;
        for f in faces.iter() {
            for p in [f.a, f.a + f.ab, f.a + f.ac] {
                lo = lo.min(p);
                hi = hi.max(p)
            }
        }
        let children = (faces.len() > 8).then(|| {
            let axis = (hi - lo).max_position();
            let mid = faces.len() / 2;
            let key = |f: &Triangle| 3. * f.a[axis] + f.ab[axis] + f.ac[axis];
            faces.select_nth_unstable_by(mid, |a, b| key(a).total_cmp(&key(b)));
            let (left, right) = faces.split_at_mut(mid);
            Box::new([Node::build(left), Node::build(right)])
        });
        Self {
            lo: lo - Vec3::splat(1e-7),
            hi: hi + Vec3::splat(1e-7),
            children,
        }
    }

    fn trace(&self, faces: &[Triangle], origin: Vec3, ray: Vec3, inv: Vec3, best: &mut f32) {
        let a = (self.lo - origin) * inv;
        let b = (self.hi - origin) * inv;
        if a.min(b).max_element().max(0.) > b.max(a).min_element().min(*best) {
            return;
        }
        if let Some(pair) = &self.children {
            let (left, right) = faces.split_at(faces.len() / 2);
            pair[0].trace(left, origin, ray, inv, best);
            pair[1].trace(right, origin, ray, inv, best);
        } else {
            for f in faces {
                if let Some(d) = f.distance(origin, ray, BIAS) {
                    *best = best.min(d);
                }
            }
        }
    }
}

pub(crate) struct Probe {
    root: Node,
    faces: Vec<Triangle>,
}

impl Probe {
    pub fn new(mesh: &IndexedMesh) -> Self {
        let mut faces: Vec<_> = mesh
            .indices
            .as_chunks::<3>()
            .0
            .iter()
            .map(|tri| {
                let [a, b, c] = tri.map(|i| Vec3::from(mesh.positions[i as usize]));
                Triangle {
                    a,
                    ab: b - a,
                    ac: c - a,
                }
            })
            .collect();
        let root = Node::build(&mut faces);

        Self { root, faces }
    }

    pub fn crosses(&self, a: Vec3, b: Vec3) -> bool {
        let delta = b - a;
        let length = delta.length();
        if length <= 2. * BIAS {
            return false;
        }
        let ray = delta / length;
        let mut best = length - BIAS;
        self.root.trace(&self.faces, a, ray, ray.recip(), &mut best);
        best < length - BIAS
    }

    pub fn contains(&self, point: Vec3) -> bool {
        // Skew rays away from axis-aligned seams. Break ties between the
        // first two directions with a third ray on imperfect envelopes.
        let odd = |ray: Vec3| self.root.odd(&self.faces, point, ray, ray.recip());
        let a = odd(Vec3::new(0.127, 0.033, 1.));
        let b = odd(Vec3::new(-0.283, 0.091, -1.));
        if a == b {
            a
        } else {
            odd(Vec3::new(1., -0.173, 0.311))
        }
    }
}

impl Node {
    fn odd(&self, faces: &[Triangle], origin: Vec3, ray: Vec3, inv: Vec3) -> bool {
        let a = (self.lo - origin) * inv;
        let b = (self.hi - origin) * inv;
        if a.min(b).max_element().max(0.) > b.max(a).min_element() {
            return false;
        }
        if let Some(pair) = &self.children {
            let (left, right) = faces.split_at(faces.len() / 2);
            pair[0].odd(left, origin, ray, inv) ^ pair[1].odd(right, origin, ray, inv)
        } else {
            faces
                .iter()
                .filter(|f| f.distance(origin, ray, 0.).is_some())
                .count()
                % 2
                == 1
        }
    }
}

pub fn bake(mesh: &mut IndexedMesh) {
    if mesh.indices.is_empty() {
        return;
    }
    let Probe { root, faces } = Probe::new(mesh);
    let directions: [Vec3; RAYS] = std::array::from_fn(|i| {
        let r = (i as f32 + 0.5) / RAYS as f32;
        let (s, c) = (2.3999631 * i as f32).sin_cos();
        Vec3::new(c * r.sqrt(), s * r.sqrt(), (1. - r).sqrt())
    });
    let mut shade = vec![0.; mesh.positions.len()];
    for (i, dark) in shade.iter_mut().enumerate() {
        let n = Vec3::from(mesh.normals[i]).normalize_or_zero();
        if n == Vec3::ZERO {
            continue;
        }
        let origin = Vec3::from(mesh.positions[i]) + n * BIAS;
        let (u, v) = n.any_orthonormal_pair();
        for d in directions {
            let ray = d.x * u + d.y * v + d.z * n;
            let mut distance = REACH;
            root.trace(&faces, origin, ray, ray.recip(), &mut distance);
            *dark += (1. - distance / REACH) / RAYS as f32;
        }
    }
    // One topology-aware blur removes sampling steps without leaking across gaps.
    let mut sum = vec![(0f32, 0u32); shade.len()];
    for face in mesh.indices.as_chunks::<3>().0 {
        let [a, b, c] = face.map(|i| i as usize);
        for (i, j, k) in [(a, b, c), (b, c, a), (c, a, b)] {
            sum[i].0 += shade[j] + shade[k];
            sum[i].1 += 2;
        }
    }
    for (i, packed) in mesh.vertex_tissue.iter_mut().enumerate() {
        let (neighbors, count) = sum[i];
        let blocked = 0.65 * shade[i] + 0.35 * neighbors / count.max(1) as f32;
        packed[1] = (packed[1] as f32 * (1. - 0.68 * blocked)).round() as u8;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_a_nearby_occluder_darkens_the_plane() {
        let sample = |height| {
            let mut mesh = IndexedMesh::from_pos_nrm_idx(
                vec![
                    [0., 0., 0.],
                    [0.001, 0., 0.],
                    [0., 0.001, 0.],
                    [-1., -1., height],
                    [1., -1., height],
                    [0., 1., height],
                ],
                vec![[0., 0., 1.]; 6],
                vec![0, 1, 2, 3, 4, 5],
            );
            mesh.vertex_tissue = vec![[1, 255, 128, 64]; 6];
            bake(&mut mesh);
            assert_eq!(mesh.vertex_tissue[3][1], 255);
            mesh.vertex_tissue[0][1]
        };
        assert_eq!(sample(-0.005), 255);
        assert!(sample(0.005) < 180);
        assert_eq!(sample(0.05), 255);
    }
}
