import {createContext, useCallback, useContext, useEffect, useState} from 'react';
import {SWR_CONSTANTS} from '@/utils/constants';
import {setEffectiveRegion} from '@/utils/currentRegion';

// 当前区域是全局状态：导航栏用它渲染下拉，页面用它在请求头里带上 x-region。
//
// 换区域时不再整页 reload —— 递增 regionVersion 让 _app.js 给页面换个 key，
// 页面重挂载后 mount 里的取数 effect 会自动用新区域重新拉一遍。效果等价于
// reload，但不会重新下载整页资源。
//
// regionReady 表示"区域已确定"，页面据此决定要不要开始取数：
// 首次访问时它一直是 false，直到探测出区域为止——这样就不会先拿服务端默认区域
// 拉一遍列表、再因为区域变了重拉一遍。已保存过区域的用户，它几乎是立刻 true。
//
// 只有"区域真的变了"才递增 version，否则初始化那一次也会白拉一次数据。
const RegionContext = createContext({
    region: '',
    regionReady: false,
    regionVersion: 0,
    switchRegion: () => {},
    previewRegion: () => {},
});

export const RegionProvider = ({children}) => {
    const [region, setRegion] = useState('');
    const [regionReady, setRegionReady] = useState(false);
    const [regionVersion, setRegionVersion] = useState(0);

    // 首帧把上次保存的区域恢复到内存。有它就等于"区域已确定"，页面可以立刻取数。
    // 刻意不动 regionVersion：页面首帧的请求已经用的是它，不必重取
    useEffect(() => {
        const saved = localStorage.getItem(SWR_CONSTANTS.CURRENT_REGION_KEY);
        if (!saved) return;
        setEffectiveRegion(saved);
        setRegion(saved);
        setRegionReady(true);
    }, []);

    // 用户选区域 / 完整探测出区域后调用：落盘 + 驱动页面重新取数
    const switchRegion = useCallback((next) => {
        if (!next) return;
        setEffectiveRegion(next);
        setRegionReady(true);

        // 值没变就只同步内存状态（挂载时用已保存区域"初始化"一次走的就是这条分支），
        // 不触发多余的重新取数
        if (localStorage.getItem(SWR_CONSTANTS.CURRENT_REGION_KEY) === next) {
            setRegion(next);
            return;
        }

        localStorage.setItem(SWR_CONSTANTS.CURRENT_REGION_KEY, next);
        setRegion(next);
        setRegionVersion(version => version + 1);
    }, []);

    // 临时选择：只影响本次会话（显示 + 请求头），不落盘。
    // 探测不完整或探测失败时用它把界面撑起来，但绝不能让这个值变成"用户已选区域"，
    // 否则之后每次加载都会跳过自动识别，用户被永久钉在一个没确认过的区域上
    const previewRegion = useCallback((next) => {
        if (!next) return;
        setEffectiveRegion(next);
        setRegion(next);
        setRegionReady(true);
    }, []);

    return (
        <RegionContext.Provider value={{region, regionReady, regionVersion, switchRegion, previewRegion}}>
            {children}
        </RegionContext.Provider>
    );
};

export const useRegion = () => useContext(RegionContext);
