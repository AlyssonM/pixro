# Pixro Press 01

![Press 01 front and rear shells rendered from CAD](press-01.png)

**Unprinted prototype.** A two-piece friction-fit case for the classic LilyGO T-Display with two loose button plungers captured by the lid. A perimeter lip and four small ribs hold the halves together. No screws, adhesive or inserts are required.

[Print model](Pixro-Press-01.3mf) · [Editable Python CAD source](enclosure.py) · [Hardware license](../../LICENSES/CERN-OHL-S-2.0.txt)

## Fabrication

The assembled shells measure 58.52 × 32.22 × 11.50 mm before button projection. Dimensions are based on measurements of the [manufacturer's board STEP file](https://github.com/Xinyuan-LilyGO/TTGO-T-Display/blob/master/3d_file/T-Display.step). The board and the STEP model are external. The generator has no input mesh.

1. Open the 3MF at 100% scale. Keep each mint inlay registered to its shell. Assign graphite to the body and buttons, mint to the inlays. For one color, assign the same material to every part. Both colors share the first 0.4 mm.
2. Start with PLA, a 0.4 mm nozzle, 0.2 mm first layer, 0.1 mm subsequent layers and three walls. Keep the outer faces and button flanges on the bed. Inspect bridges and the USB opening in the slicer.
3. Test the empty halves first. Check the four ribs and adjust `GAP` or `RIB` if necessary. The nominal local interference is 0.05 mm. Never force the assembly.
4. With power disconnected, place the front face down. Insert both buttons with the stems through the openings. Place the board screen down with the USB port in its cutout. Align the rear lip and press gently around the edges.
5. Verify the display, connector clearance, board support and free return of both buttons before powering up. Check for a stuck boot button. Board revisions, switch height and printer tolerances can require adjustment. This design does not accommodate a battery or pin headers.

## Regenerate

Use Python 3.12 in a virtual environment at the repository root.

```sh
python -m pip install -r hardware/case/requirements.txt
python hardware/case/enclosure.py
```

The generator checks closed volumes, inlay contact, shell connectivity, overlap and 3MF import. It does not test physical fit, thermal behavior, retention force or switch travel.

## Source notice

Copyright Pixro contributors. Licensed under CERN-OHL-S-2.0. Source location within this distribution is `hardware/case/`. Keep this notice, the editable generator, build instructions and license together. When distributing physical products, supply the complete corresponding design source or provide the required source location and notices under the license.
