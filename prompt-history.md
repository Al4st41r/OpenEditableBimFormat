# OpenEditableBimFormat - Prompt History

## 2026-11-10

### Prompt 1
> can you review this projact and produce an overview and revomendations

### Prompt 2
> save summary as a review-argon.md


## 2026-11-19

### Prompt 3
> Review the questions below and create issues to resolve if there is not a suitable answer: In detail editor how do I add properties for shearing layers and construction sequence etc. Can I open the axo viewer from the main editor. Can I print 2d and 3d next to each other. Can I just start drawing a detail and view it as an axo without having to make a building? How could we make it happen?

### Prompt 4
> Review and update the roadmap. What milestones do you suggest? Then continue with issues as you see fit, reviewing the list after each one.

### Prompt 5
> 114 close

### Prompt 6
> did you do the comparison of llm edits of oebf and ifc ?

### Prompt 7
> yes draft the task set and scoring

### Prompt 8
> two models, one repair round, our IFC export

## 2026-11-20

### Prompt 9
> push main and tag v0.4.0

### Prompt 10
> what are the results of the benchmark?

### Prompt 11
> can you not run it in this session using this login?

### Prompt 12
> can you serve that to me so incan read it from a architools address

### Prompt 13
> in notes?

### Prompt 14
> fix the primer and rerun the IFC side

### Prompt 15
> is the token count smaller and speed faster with oebf. the format was designed to be faster and more efficient for LLMs is it proving to be?

### Prompt 16
> yes, do the patch protocol and rerun OEBF

## 2026-11-21

### Prompt 17
> how's the run going?

### Prompt 18
> run it on the NMB bundle

## 2026-11-30

### Prompt 19
> Workspace 5/5: launch page, redirects from the old pages, and docs. Step 5 of 5. Plan: `docs/plans/2026-11-29-workspace-and-navigation.md`. The launch page has three cards: Viewer (read-only, unchanged), Model editor and Workspace. `profile-editor.html`, `detail-editor.html` and `detail-axo.html` redirect to `workspace.html`, keeping `?bundle=` and `?detail=` (and a profile id), for one release. After that release they are removed. README, `docs/roadmap.md`, `docs/project-status.md` and the in-app help describe the two windows.

## 2026-12-01

### Prompt 20
> Remove the redirect pages profile-editor.html, detail-editor.html and detail-axo.html after the next release. Follow-on to #227. The three pages redirect to workspace.html for one release (mapping in viewer/src/workspace/redirectParams.js). After the next release: delete the pages, their Vite inputs, redirectParams.js, redirectPage.js, tests/e2e/redirects.spec.js and the REDIRECTS test in viewer/src/ui/pages.test.js, and update README.md.
