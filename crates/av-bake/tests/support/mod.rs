//! Geometry checks on the final, position-welded triangles. All units are mm.
use glam::DVec3 as V;
use std::collections::{BTreeMap, BTreeSet, HashMap};

type Triangle = [V; 3];
type Edge = ([i16; 3], [i16; 3]);
type EdgeNormals = ([i8; 4], [i8; 4]);

fn edges<T: Copy>([a, b, c]: [T; 3]) -> [(T, T); 3] {
    [(a, b), (b, c), (c, a)]
}

struct Face {
    triangle: Triangle,
    min: V,
    max: V,
    normal: V,
}

impl Face {
    fn new([a, b, c]: Triangle) -> Self {
        Self {
            triangle: [a, b, c],
            min: a.min(b).min(c),
            max: a.max(b).max(c),
            normal: (b - a).cross(c - a),
        }
    }

    fn contains_projection(&self, p: V) -> bool {
        edges(self.triangle)
            .iter()
            .all(|&(a, b)| self.normal.dot((b - a).cross(p - a)) >= 0.)
    }

    fn point_distance_sq(&self, p: V) -> f64 {
        if self.normal.length_squared() > 0. && self.contains_projection(p) {
            let d = self.normal.dot(p - self.triangle[0]);
            return d * d / self.normal.length_squared();
        }
        let mut best = f64::INFINITY;
        for (a, b) in edges(self.triangle) {
            let edge = b - a;
            let t = (p - a).dot(edge) / edge.length_squared().max(f64::EPSILON);
            best = best.min(p.distance_squared(a + edge * t.clamp(0., 1.)));
        }
        best
    }

    fn distance_sq(&self, other: &Self) -> f64 {
        let mut best = f64::INFINITY;
        // Test both edge/face intersections and closest vertex/face pairs.
        for (source, target) in [(self, other), (other, self)] {
            let signed = |p: V| target.normal.dot(p - target.triangle[0]);
            for (p, q) in edges(source.triangle) {
                let (x, y) = (signed(p), signed(q));
                if x * y < 0. && target.contains_projection(p.lerp(q, x / (x - y))) {
                    return 0.;
                }
                best = best.min(target.point_distance_sq(p));
            }
        }
        // Closest points can also be interior to two nonparallel edges.
        for (p, q) in edges(self.triangle) {
            for (a, b) in edges(other.triangle) {
                let (u, v, w) = (q - p, b - a, a - p);
                let n = u.cross(v);
                let denom = n.length_squared();
                if denom > f64::EPSILON
                    && (0.0..=denom).contains(&w.cross(v).dot(n))
                    && (0.0..=denom).contains(&w.cross(u).dot(n))
                {
                    best = best.min(w.dot(n).powi(2) / denom);
                }
            }
        }
        best
    }

    // Double-sided Möller–Trumbore test. Ignore crossings at the ray origin.
    fn crossed(&self, origin: V, direction: V) -> bool {
        let [a, b, c] = self.triangle;
        let h = direction.cross(c - a);
        let det = (b - a).dot(h);
        if det.abs() < 1e-14 {
            return false;
        }
        let u = (origin - a).dot(h) / det;
        if !(0.0..=1.0).contains(&u) {
            return false;
        }
        let q = (origin - a).cross(b - a);
        let v = direction.dot(q) / det;
        v >= 0. && u + v <= 1. && (c - a).dot(q) / det > 1e-9
    }
}

pub struct Mesh {
    faces: Vec<Face>,
    vertices: Vec<V>,
    boundary: BTreeMap<Edge, EdgeNormals>,
    pub irregular_edges: usize,
}

#[derive(Default)]
pub struct Penetration {
    pub inside: usize,
    pub uncertain: usize,
    pub depth: f64,
    pub point: Option<V>,
}

impl Mesh {
    pub fn from_quantized(
        positions: &[[i16; 4]],
        normals: &[[i8; 4]],
        indices: &[u32],
        scale: [f32; 3],
    ) -> Self {
        assert_eq!(positions.len(), normals.len());
        let (triangles, remainder) = indices.as_chunks::<3>();
        assert!(!triangles.is_empty() && remainder.is_empty());
        // Match the client's Float32 positions before converting to mm.
        let decode = |xyz: [i16; 3]| {
            V::from_array(std::array::from_fn(|i| {
                f64::from(f32::from(xyz[i]) * scale[i]) * 1000.
            }))
        };
        let mut vertices = BTreeSet::new();
        let mut counts = HashMap::new();
        let mut boundary = BTreeMap::new();
        let mut faces = Vec::with_capacity(triangles.len());
        for tri in triangles {
            let points = tri.map(|i| {
                let [x, y, z, _] = positions[i as usize];
                [x, y, z]
            });
            // Weld exact positions across tissue seams before checking closure.
            vertices.extend(points);
            for ((a, b), (i, j)) in edges(points).into_iter().zip(edges(*tri)) {
                if boundary.remove(&(b, a)).is_none() {
                    boundary.insert((a, b), (normals[i as usize], normals[j as usize]));
                }
                *counts.entry((a.min(b), a.max(b))).or_insert(0) += 1;
            }
            faces.push(Face::new(points.map(decode)));
        }
        Self {
            faces,
            vertices: vertices.into_iter().map(decode).collect(),
            boundary,
            irregular_edges: counts.values().filter(|&&n| n != 2).count(),
        }
    }

    pub fn shared_edges(&self, other: &Self) -> usize {
        self.boundary
            .iter()
            .filter(|&(&(a, b), &(u, v))| other.boundary.get(&(b, a)) == Some(&(v, u)))
            .count()
    }

    pub fn distance(&self, other: &Self) -> f64 {
        let mut best = f64::INFINITY;
        for a in &self.faces {
            for b in &other.faces {
                let lower = (a.min - b.max).max(b.min - a.max).max(V::ZERO);
                if lower.length_squared() < best {
                    best = best.min(a.distance_sq(b));
                    if best == 0. {
                        return 0.;
                    }
                }
            }
        }
        best.sqrt()
    }

    // Evaluate every distinct vertex, including those near a surface crossing.
    // The sample maximum is a lower bound on the worst continuous overlap.
    pub fn penetration(&self, shell: &Self) -> Penetration {
        let mut result = Penetration::default();
        for &p in &self.vertices {
            let votes = [
                V::new(1., 0.17, -0.23),
                V::new(-0.15, 1., 0.11),
                V::new(0.61, 0.07, 1.),
            ]
            .into_iter()
            .filter(|&v| shell.faces.iter().filter(|t| t.crossed(p, v)).count() % 2 == 1)
            .count();
            if votes == 3 {
                result.inside += 1;
                let depth = shell
                    .faces
                    .iter()
                    .map(|t| t.point_distance_sq(p))
                    .fold(f64::INFINITY, f64::min)
                    .sqrt();
                if depth > result.depth {
                    result.depth = depth;
                    result.point = Some(p);
                }
            } else if votes != 0 {
                result.uncertain += 1;
            }
        }
        result
    }
}

#[test]
fn closest_features_include_edge_interiors_and_faces() {
    let lower = Face::new([-V::X, V::X, V::Y - V::Z]);
    let raised = Face::new([V::Z - V::Y, V::Z + V::Y, V::Z * 2.]);
    assert_eq!(lower.distance_sq(&raised), 1.);
    let face = Face::new([-V::X, V::X, V::Y]);
    let crossing = Face::new([V::Y * 0.5 - V::Z, V::Y * 0.5 + V::Z, V::Y * 2.]);
    assert_eq!(face.distance_sq(&crossing), 0.);
    assert_eq!(face.point_distance_sq(V::Y * 0.5 + V::Z * 3.), 9.);
}

#[test]
fn welded_tetrahedron_distinguishes_interior_and_open_shells() {
    let vertices = [
        [0, 0, 0, 0],
        [8, 0, 0, 0],
        [0, 8, 0, 0],
        [0, 0, 8, 0],
        [0, 0, 0, 0],
    ];
    let indices = [0, 1, 2, 4, 2, 3, 0, 3, 1, 2, 1, 3];
    let scale = [0.001; 3];
    let normals = [[0; 4]; 5];
    let shell = Mesh::from_quantized(&vertices, &normals, &indices, scale);
    assert_eq!(shell.irregular_edges, 0);
    let open = Mesh::from_quantized(&vertices, &normals, &indices[..9], scale);
    assert_eq!(open.irregular_edges, 3);
    let cap = Mesh::from_quantized(&vertices, &normals, &indices[9..], scale);
    assert_eq!(open.shared_edges(&cap), 3);
    let mut flipped = normals;
    flipped[1][1] = -127;
    let cap = Mesh::from_quantized(&vertices, &flipped, &indices[9..], scale);
    assert_eq!(open.shared_edges(&cap), 1);
    let probe = Mesh::from_quantized(
        &[[1, 1, 1, 0], [-1, 1, 1, 0], [1, -1, 1, 0]],
        &normals[..3],
        &[0, 1, 2],
        scale,
    );
    let p = probe.penetration(&shell);
    assert_eq!((p.inside, p.uncertain), (1, 0));
    assert!((p.depth - 1.).abs() < 1e-6);
}
