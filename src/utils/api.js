import {getAccessKey} from './auth';
import {getEffectiveRegion} from './currentRegion';

/**
 * 创建统一的API请求方法
 * @param {string} url - 请求URL
 * @param {Object} options - fetch选项
 * @returns {Promise<Response>}
 */
export const apiRequest = async (url, options = {}) => {
    // 生效中的区域：优先内存（可能是尚未落盘的临时选择），其次 localStorage
    const currentRegion = getEffectiveRegion();

    // 合并headers
    const headers = {
        'x-access-key': getAccessKey(),
        'x-region': currentRegion,
        ...options.headers,
    };

    // 返回fetch请求
    return fetch(url, {
        ...options,
        headers,
    });
}; 