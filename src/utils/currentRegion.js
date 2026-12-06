import {SWR_CONSTANTS} from '@/utils/constants';

// 本次会话"生效中"的区域，供 apiRequest 拼 x-region 请求头。
//
// 为什么不直接读 localStorage：探测不完整时给出的区域是"临时选择"，刻意不落盘
// （落盘就会被当成"用户选过的区域"，以后再也不自动识别）。但页面又必须立刻用它取数，
// 所以临时选择只写在这里——活着的是内存，落盘的只有用户确认过或完整探测出的区域。
let effectiveRegion = '';

export const setEffectiveRegion = (region) => {
    effectiveRegion = region || '';
};

export const getEffectiveRegion = () => {
    if (effectiveRegion) return effectiveRegion;
    if (typeof window === 'undefined') return '';
    return localStorage.getItem(SWR_CONSTANTS.CURRENT_REGION_KEY) || '';
};
