use super::*;
use Placement::*;

impl Film {
    fn row(&self, name: &str) -> ClipRow {
        self.rt
            .clip_outline(&self.ep())
            .unwrap()
            .clips
            .into_iter()
            .find(|c| c.name == name)
            .unwrap()
    }

    fn drag(
        &self,
        name: &str,
        parent: Option<&str>,
        target: &str,
        target_parent: Option<&str>,
        placement: Placement,
    ) -> Option<String> {
        self.rt
            .move_clip(&self.ep(), name, parent, target, target_parent, placement)
            .unwrap()
    }
}

#[test]
fn sidebar_reorders_whole_pairs_in_playback_order_and_preserves_undo() {
    let film = Film::new(&[("a", &[2.]), ("b", &[3.]), ("c", &[4.]), ("d", &[1.])]);
    let group = film.drag("a", None, "b", None, Inside).unwrap();
    let p = Some(group.as_str());
    assert_eq!(film.top(), [&group, "c", "d"]);
    assert_eq!(film.row(&group).children, ["a", "b"]);
    assert!(film.row(&group).reorderable);
    film.drag("c", None, &group, None, Inside);
    let before = film.file(&group);
    // The stored two-second child is longer now. Use the settled length.
    film.append("a", "acts/a/generations/a-0.mov");
    film.drag("c", p, "a", p, Before);
    assert_eq!(film.row(&group).children, ["c", "a", "b"]);
    assert_eq!(
        pictures(&film.read(&group)),
        [
            ("c-0.mov".into(), 0.),
            ("a-0.mov".into(), 4.),
            ("a-0.mov".into(), 6.),
            ("b-0.mov".into(), 8.)
        ]
    );
    film.step(&group, Direction::Undo);
    assert_eq!(film.file(&group), before);
    film.step(&group, Direction::Redo);
    film.drag("c", p, "b", p, After);
    assert_eq!(film.row(&group).children, ["a", "b", "c"]);
    film.drag("a", p, &group, None, Inside);
    assert_eq!(film.row(&group).children, ["b", "c", "a"]);
    film.drag("d", None, &group, None, Before);
    assert_eq!(film.top(), ["d", &group]);
    let board = film
        .root()
        .join("acts")
        .join(&group)
        .join("storyboard.json");
    assert!(!film.row(&group).has_storyboard);
    fs::write(
        board,
        json!({"version":1,"shots":[{"id":"s","durationMs":1000}]}).to_string(),
    )
    .unwrap();
    assert!(film.row(&group).has_storyboard);
}

#[test]
fn sidebar_moves_between_levels_without_flattening_or_deleting_empty_parents() {
    let film = Film::new(&[("a", &[2.]), ("b", &[3.]), ("c", &[4.]), ("d", &[1.])]);
    let outer = film.drag("b", None, "a", None, Inside).unwrap();
    let p = Some(outer.as_str());
    let inner = film.drag("a", p, "b", p, Inside).unwrap();
    let q = Some(inner.as_str());
    assert_eq!(film.row(&outer).children, [inner.as_str()]);
    assert_eq!(film.row(&inner).children, ["a", "b"]);
    let inner_yaml = film.file(&inner);
    film.drag("c", None, "a", q, Before);
    assert_eq!(film.row(&inner).children, ["c", "a", "b"]);
    film.drag("c", q, &inner, p, After);
    assert_eq!(film.row(&outer).children, [inner.as_str(), "c"]);
    assert_eq!(film.file(&inner), inner_yaml);
    assert_eq!(
        pictures(&film.read(&outer)),
        [
            ("a-0.mov".into(), 0.),
            ("b-0.mov".into(), 2.),
            ("c-0.mov".into(), 5.)
        ]
    );
    let other = film.drag("c", p, "d", None, Inside).unwrap();
    assert_eq!(film.row(&other).children, ["d", "c"]);
    film.drag(&inner, p, &other, None, Inside);
    assert!(film.row(&outer).children.is_empty());
    assert!(film
        .root()
        .join("acts")
        .join(&outer)
        .join("draft.md")
        .exists());
    assert_eq!(film.row(&other).children, ["d", "c", inner.as_str()]);
    assert_eq!(film.file(&inner), inner_yaml);
    film.drag(&inner, Some(&other), &outer, None, Before);
    assert_eq!(film.top(), [inner.as_str(), outer.as_str(), other.as_str()]);
    assert_eq!(film.row(&other).children, ["d", "c"]);
    assert_eq!(film.row(&inner).children, ["a", "b"]);
}

#[test]
fn sidebar_groups_blank_clips_and_later_follows_their_first_shots() {
    let dir = tempfile::tempdir().unwrap();
    let root = dunce::canonicalize(dir.path()).unwrap();
    let lease = ProjectRuntime::try_lease(&root).unwrap().unwrap();
    let rt = ProjectRuntime::open(root.clone(), None, lease).unwrap();
    let film = Film { rt, _dir: dir };
    let ep = film.ep();
    assert_eq!(ep.acts, ["act-01"]);
    assert!(!root.join("acts/act-01").exists());
    {
        let _guard = film.rt.edit_lock().unwrap();
        film.rt.create("act", "next", Some(&ep)).unwrap();
    }
    let group = film.drag("next", None, "act-01", None, Inside).unwrap();
    assert_eq!(film.row(&group).children, ["act-01", "next"]);
    assert_eq!(film.row(&group).duration_sec, 6.);
    let take = "acts/act-01/generations/first.mov";
    fs::write(root.join(take), b"first").unwrap();
    film.rt.full_scan(false).unwrap();
    let mut asset = film.rt.db.get_by_rel_path(take).unwrap().unwrap();
    asset.duration_ms = Some(1700);
    film.rt.db.upsert_discovered(&asset).unwrap();
    film.append("act-01", take);
    assert_eq!(film.row(&group).duration_sec, 4.7);
    assert!(film.row(&group).reorderable);
    film.drag("next", Some(&group), "act-01", Some(&group), Before);
    assert_eq!(pictures(&film.read(&group)), [("first.mov".into(), 3.)]);
}

#[test]
fn sidebar_rejects_cycles_stale_parents_shared_rows_and_edited_pairs() {
    let film = Film::new(&[("a", &[2.]), ("b", &[3.]), ("c", &[4.]), ("d", &[1.])]);
    let stale = film.ep();
    let group = film.drag("b", None, "a", None, Inside).unwrap();
    let p = Some(group.as_str());
    let ep = film.ep();
    let before = film.file(&group);
    let order = film.ep().acts;
    assert!(film
        .rt
        .move_clip(&ep, &group, None, "a", p, Inside)
        .is_err());
    assert!(film.rt.move_clip(&ep, &group, None, "a", p, After).is_err());
    assert!(film.rt.move_clip(&ep, "a", None, "b", p, Before).is_err());
    assert!(film.rt.move_clip(&ep, "a", p, "b", None, Inside).is_err());
    assert!(film
        .rt
        .move_clip(&stale, "c", None, "d", None, Inside)
        .is_err());
    assert_eq!(film.file(&group), before);
    assert_eq!(film.ep().acts, order);
    film.append("c", "acts/a/cut.yaml");
    assert!(!film.row(&group).reorderable);
    assert!(film.rt.move_clip(&ep, "a", p, "d", None, Before).is_err());
    assert_eq!(film.file(&group), before);
    film.step("c", Direction::Undo);
    let id = film.read(&group).cut.clips[0].id.clone();
    film.edit(
        &group,
        json!({"op":"fade","clip":id,"fadeInSec":0.3,"fadeOutSec":0.}),
    );
    let edited = film.file(&group);
    assert!(!film.row(&group).reorderable);
    assert!(film.rt.move_clip(&ep, "a", p, "d", None, Before).is_err());
    assert_eq!(film.file(&group), edited);
    // A mixed timeline can still be extended without disturbing existing blocks.
    film.append(&group, "acts/c/generations/c-0.mov");
    let previous = film.read(&group);
    film.drag("d", None, &group, None, Inside);
    let next = film.read(&group);
    assert_eq!(
        previous.cut.clips,
        next.cut.clips[..previous.cut.clips.len()]
    );
    assert_eq!(film.row(&group).children, ["a", "b", "d"]);
}
