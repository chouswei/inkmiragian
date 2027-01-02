//! INK-R141: the line diff of desk_diff in O((n+m) log(n+m)) time and linear memory, keyed by stable id.
//!
//! The key rule, in two passes that each match keys naming at most one line a side, so that the longest common
//! subsequence of the keys is a longest increasing subsequence:
//!
//! 1. A line whose text occurs once in each file is keyed by its text. These matches split both files into gaps.
//! 2. Inside one gap, a line whose text occurs once in each side of the gap is again keyed by its text. Any other line
//!    is keyed by (owner, text, ordinal): the owner is the path of stable ids of the blocks around the line, and the
//!    ordinal counts the earlier lines of the gap with the same text under that owner. The stable id of a block is the
//!    short name `<'...'>` of the line that opens it, else its declared name, else (no declaration) that line's text.
//!    So the `}` or a repeated attribute of one element is not confused with the same text in another.
//!
//! Where every line text occurs once a side, the output is the Node release's (an LCS table), ties included. With
//! repeated lines it can differ and can list more lines, because an exact LCS has no such bound.

use std::collections::HashMap;

const MAX_LINES: usize = 3000;
const MAX_OUT: usize = 200;

/// "-" lines only in the repo copy `a`, "+" lines only on the desk `b`. Capped; the flag says it was cut.
pub fn line_diff(a: &[&str], b: &[&str]) -> (String, bool) {
    let (n, m) = (a.len(), b.len());
    // The Node release's refusal, kept so the output stays the same; the algorithm itself does not need it.
    if n > MAX_LINES || m > MAX_LINES {
        return (
            format!("(files too large to diff: {n} vs {m} lines; compare the sha256 values)"),
            true,
        );
    }
    let mut out = Vec::new();
    let (mut i, mut j) = (0, 0);
    // The sentinel (n, m) closes the last gap.
    for (x, y) in anchors(a, b).into_iter().chain([(n, m)]) {
        // Equal lines at either end of the gap before an anchor are unchanged too.
        while i < x && j < y && a[i] == b[j] {
            i += 1;
            j += 1;
        }
        let (mut x_end, mut y_end) = (x, y);
        while i < x_end && j < y_end && a[x_end - 1] == b[y_end - 1] {
            x_end -= 1;
            y_end -= 1;
        }
        // The Node release lists a gap's additions before its removals.
        out.extend(b[j..y_end].iter().map(|l| format!("+{l}")));
        out.extend(a[i..x_end].iter().map(|l| format!("-{l}")));
        (i, j) = (x + 1, y + 1);
    }
    let truncated = out.len() > MAX_OUT;
    out.truncate(MAX_OUT);
    (out.join("\n"), truncated)
}

/// A line's key: (owner, text, ordinal).
type Key<'a> = (u32, &'a str, u32);
/// The owner of a key made of the line text alone.
const ANY_OWNER: u32 = u32::MAX;

/// The matched (line of `a`, line of `b`) pairs, increasing on both sides.
fn anchors(a: &[&str], b: &[&str]) -> Vec<(usize, usize)> {
    let (mut names, mut ids) = (HashMap::new(), HashMap::new());
    let a_owners = owners(a, &mut names, &mut ids);
    let b_owners = owners(b, &mut names, &mut ids);
    let first = longest_increasing(&unique(a, b));
    let mut out = Vec::new();
    let (mut i, mut j) = (0, 0);
    for (x, y) in first.into_iter().chain([(a.len(), b.len())]) {
        let points = keyed(&a[i..x], &a_owners[i..x], &b[j..y], &b_owners[j..y]);
        out.extend(
            longest_increasing(&points)
                .iter()
                .map(|&(p, q)| (i + p, j + q)),
        );
        out.push((x, y));
        (i, j) = (x + 1, y + 1);
    }
    out.pop(); // the sentinel
    out
}

/// How often each text occurs in `a` and in `b`.
fn counts<'a>(a: &[&'a str], b: &[&'a str]) -> HashMap<&'a str, (u32, u32)> {
    let mut count: HashMap<&str, (u32, u32)> = HashMap::new();
    for l in a {
        count.entry(l).or_default().0 += 1;
    }
    for l in b {
        count.entry(l).or_default().1 += 1;
    }
    count
}

/// Pass 1: the pairs of texts that occur once on each side, in the order of `a`.
fn unique(a: &[&str], b: &[&str]) -> Vec<(usize, usize)> {
    let count = counts(a, b);
    let at: HashMap<&str, usize> = b.iter().copied().zip(0..).collect();
    a.iter()
        .enumerate()
        .filter(|(_, l)| count.get(*l) == Some(&(1, 1)))
        .filter_map(|(i, l)| at.get(l).map(|&j| (i, j)))
        .collect()
}

/// Pass 2: the pairs of equal keys of one gap, in the order of `a`.
fn keyed<'a>(
    a: &[&'a str],
    a_owners: &[u32],
    b: &[&'a str],
    b_owners: &[u32],
) -> Vec<(usize, usize)> {
    let count = counts(a, b);
    let keys = |lines: &[&'a str], owners: &[u32]| -> Vec<Key<'a>> {
        let mut seen: HashMap<(u32, &'a str), u32> = HashMap::new();
        let mut out = Vec::with_capacity(lines.len());
        for (&line, &owner) in lines.iter().zip(owners) {
            out.push(if count.get(line) == Some(&(1, 1)) {
                (ANY_OWNER, line, 0)
            } else {
                let ordinal = seen.entry((owner, line)).or_default();
                *ordinal += 1;
                (owner, line, *ordinal)
            });
        }
        out
    };
    let at: HashMap<_, usize> = keys(b, b_owners).into_iter().zip(0..).collect();
    keys(a, a_owners)
        .iter()
        .enumerate()
        .filter_map(|(i, k)| at.get(k).map(|&j| (i, j)))
        .collect()
}

/// The owner of each line: a number for the path of stable ids of the blocks around it, shared by both files through
/// `ids`; 0 is the file itself.
fn owners<'a>(
    lines: &[&'a str],
    names: &mut HashMap<&'a str, u32>,
    ids: &mut HashMap<(u32, u32), u32>,
) -> Vec<u32> {
    let mut open = Vec::new();
    let mut in_comment = false;
    let mut out = Vec::with_capacity(lines.len());
    for &line in lines {
        out.push(open.last().copied().unwrap_or(0));
        let mut label = None;
        // Braces in comments and quoted names open and close nothing.
        let mut chars = line.chars().peekable();
        let mut quote = None;
        while let Some(c) = chars.next() {
            if in_comment {
                in_comment = !(c == '*' && chars.next_if_eq(&'/').is_some());
            } else if let Some(q) = quote {
                if c == '\\' {
                    chars.next();
                } else if c == q {
                    quote = None;
                }
            } else {
                match c {
                    '\'' | '"' => quote = Some(c),
                    '/' if chars.next_if_eq(&'*').is_some() => in_comment = true,
                    '/' if chars.peek() == Some(&'/') => break,
                    '{' => {
                        let parent = open.last().copied().unwrap_or(0);
                        // One long line may open many blocks; its text is read and hashed only once.
                        let name = *label.get_or_insert_with(|| {
                            let next = names.len() as u32;
                            *names.entry(stable_id(line)).or_insert(next)
                        });
                        let next = ids.len() as u32 + 1;
                        open.push(*ids.entry((parent, name)).or_insert(next));
                    }
                    '}' => {
                        open.pop();
                    }
                    _ => {}
                }
            }
        }
    }
    out
}

/// The declared identity of the element a line opens: its short name, else its name, else the line itself.
fn stable_id(line: &str) -> &str {
    if let Some((_, rest)) = line.split_once("<'") {
        if let Some((id, _)) = rest.split_once("'>") {
            return id;
        }
    }
    let head = line.split([':', '{', '=', '[', ';']).next().unwrap_or("");
    head.split_whitespace().last().unwrap_or(line)
}

/// The longest chain of `points` (ordered by their first value) whose second value increases. Of equally long chains
/// it takes the one the Node release's table walk takes: each step goes as far along `b` as it can.
fn longest_increasing(points: &[(usize, usize)]) -> Vec<(usize, usize)> {
    // tails[k]: the largest second value that starts a chain of k+1 points among those seen, so it falls with k.
    let mut tails: Vec<usize> = Vec::new();
    let mut length = vec![0; points.len()];
    for (p, &(_, j)) in points.iter().enumerate().rev() {
        let k = tails.partition_point(|&t| t > j);
        match tails.get_mut(k) {
            Some(t) => *t = j,
            None => tails.push(j),
        }
        length[p] = k + 1;
    }
    let mut need = tails.len();
    let mut chain: Vec<(usize, usize)> = Vec::with_capacity(need);
    for (p, &(i, j)) in points.iter().enumerate() {
        if length[p] == need && chain.last().is_none_or(|&(_, last)| j > last) {
            chain.push((i, j));
            need -= 1;
        }
    }
    chain
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The Node release's diff: a longest common subsequence over a whole table.
    fn node(a: &[&str], b: &[&str]) -> Vec<String> {
        let (n, m) = (a.len(), b.len());
        let mut t = vec![vec![0usize; m + 1]; n + 1];
        for i in (0..n).rev() {
            for j in (0..m).rev() {
                t[i][j] = if a[i] == b[j] {
                    t[i + 1][j + 1] + 1
                } else {
                    t[i + 1][j].max(t[i][j + 1])
                };
            }
        }
        let (mut i, mut j, mut out) = (0, 0, Vec::new());
        while i < n || j < m {
            if i < n && j < m && a[i] == b[j] {
                i += 1;
                j += 1;
            } else if j < m && (i == n || t[i][j + 1] >= t[i + 1][j]) {
                out.push(format!("+{}", b[j]));
                j += 1;
            } else {
                out.push(format!("-{}", a[i]));
                i += 1;
            }
        }
        out
    }

    #[test]
    fn matches_the_node_diff_when_no_side_repeats_a_line() {
        let mut seed = 0x2545_f491_4f6c_dd1d_u64;
        let mut next = move |n: u64| {
            seed ^= seed << 13;
            seed ^= seed >> 7;
            seed ^= seed << 17;
            seed % n
        };
        let pool: Vec<String> = (0..24).map(|i| format!("part def P{i};")).collect();
        for case in 0..2000 {
            // Distinct lines of one pool, each side shuffled a little and cut short.
            let mut side = || {
                let mut lines: Vec<&str> = pool.iter().map(String::as_str).collect();
                for _ in 0..next(12) {
                    let (i, j) = (next(24) as usize, next(24) as usize);
                    lines.swap(i, j);
                }
                for _ in 0..next(12) {
                    lines.remove(next(lines.len() as u64) as usize);
                }
                lines
            };
            let (a, b) = (side(), side());
            let want = node(&a, &b).join("\n");
            assert_eq!(line_diff(&a, &b).0, want, "case {case}: {a:?} {b:?}");
        }
    }

    /// The intended difference (INK-R141): a repeated line pairs only inside the element that owns it, so the lines of
    /// replaced elements show as removed and added where the Node release's diff keeps them.
    #[test]
    fn a_repeated_line_pairs_by_its_owners_stable_id() {
        let a = [
            "part def <'B'> B {",
            "x;",
            "}",
            "part def <'E'> E {",
            "x;",
            "}",
        ];
        let b = [
            "part def <'C'> C {",
            "x;",
            "}",
            "part def <'F'> F {",
            "x;",
            "}",
        ];
        assert_eq!(
            node(&a, &b),
            [
                "+part def <'C'> C {",
                "-part def <'B'> B {",
                "+part def <'F'> F {",
                "-part def <'E'> E {",
            ]
        );
        assert_eq!(
            line_diff(&a, &b).0.lines().collect::<Vec<_>>(),
            [
                "+part def <'C'> C {",
                "+x;",
                "+}",
                "+part def <'F'> F {",
                "-part def <'B'> B {",
                "-x;",
                "-}",
                "-part def <'E'> E {",
            ]
        );
    }
}
