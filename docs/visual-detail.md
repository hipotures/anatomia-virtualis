# Atlas surface detail

Regenerate the raw dump and bake using the README commands. The Blender extractor
writes raw v4 with unmodified base meshes for collections 2 and 9 in addition to
the seven anatomical systems. Node parity remains mandatory from v3 onward.
Older raw dumps remain usable without those extra inputs.

The baker applies the same license filter to all inputs. The ordered
`build_report.json.surface_inputs` map records original object names, collection,
license, available TA2 code and linked muscles. Empty lists preserve unmatched
patches. Only explicit side matches and named parts or heads of a shared muscle
are linked. Attachments never enter the catalog, search, pins or quizzes.
These derived assets retain Z-Anatomy licensing separately from the CC0 code.
