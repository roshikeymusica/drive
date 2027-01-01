/**
 * 길의 폭과, 폭에 따라 정해지는 거리. 길을 넓히거나 좁힐 때는 이 파일과 assets/blender/structures.py 를 같이 고친다.
 * 모두 길 중심에서의 거리(m)다. 바다 쪽에 쓸 때는 - 를 붙인다.
 */
export const LANE_WIDTH = 3.5;
/** 한쪽 차로 수 */
export const LANES = 3;
/** 바깥쪽 흰 선 */
export const EDGE_LINE = LANE_WIDTH * LANES;
/** 가운데 차로의 한가운데. 출발하거나 복귀할 때 여기에 놓는다 */
export const LANE = LANE_WIDTH * 1.5;
/** 포장 끝. 여기서 SHOULDER 까지는 땅속으로 내려간다 */
export const PAVED_HALF = 11.5;
export const SHOULDER = PAVED_HALF + 0.4;
export const RAIL_D = 12.7;
/** 길 옆으로 이만큼은 길 높이에 맞춰 평평하게 깎는다 */
export const FLAT_HALF = 18;

/** 터널과 다리 안에서 길로 치는 폭의 절반 */
export const INSIDE_HALF = 13;
/** 터널과 다리의 보도가 시작되는 곳 */
export const WALK = PAVED_HALF + 0.05;
/** 차가 부딪히는 터널 벽과 다리 난간 */
export const TUNNEL_WALL = 12.45;
export const BRIDGE_WALL = 12.15;
/** 터널 꼭대기. 벽은 SPRING 높이까지 곧고 그 위는 타원이다 */
export const BORE_TOP = 10.6;
export const BORE_SPRING = 3;
/** 터널 천장 조명의 자리 */
export const LAMP_X = 6.3;
export const LAMP_Y = 9.4;
/** 이보다 위에 있으면 터널 안이 아니라 산 위에 있는 것이다 */
export const CROWN = 9.7;

/** 휴게소 마당의 바다 쪽 끝 */
export const LOT_EDGE = 41.4;
