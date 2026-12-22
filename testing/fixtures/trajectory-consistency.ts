// sample-b, primary Control 22665. Independently evaluated from the raw
// plan and optimized XY using NumPy interpolation and two-point Gauss quadrature.
// The optional last column counts coincident clock pairs once. Original knot
// counts still verify full-resolution peak and quadrature coverage.
export const comparisonCases = [
  [22664, 'planning', false, 2.979854106903076, 76, 0, 0],
  [22664, 'planning', true, 9.399998474121094, 236, 0, 0],
  [22664, 'reference', false, 2.979854106903076, 60, .00000513814581506, .0000177747951085],
  [22664, 'target', false, 2.979854106903076, 60, .000219054129696, .000348129550979],
  [22667, 'planning', false, 2.960029125213623, 144, .000398468699931, .000870518627339, 76],
  [22667, 'planning', true, 9.279998588562012, 428, .000630658645189, .00102616523807, 233],
  [22667, 'reference', false, 2.960029125213623, 60, .000398461884248, .000867142053214],
  [22667, 'target', false, 2.960029125213623, 60, .000514350890646, .00102909905299],
] as const;
