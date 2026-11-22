/**
 * The lecture-board delivery helpers now live in a neutral module, because the browser
 * video export imports them too (W3 review, 22 Nov 2026). Kept here for server callers.
 */
export {
  withoutLectureBoard,
  withoutLectureBoardDelivery,
} from '@/lib/whiteboard/lecture-board-delivery';
