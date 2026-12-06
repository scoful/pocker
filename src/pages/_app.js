import "@/styles/globals.css";
import {ThemeProvider} from '@/utils/themeContext';
import {RegionProvider, useRegion} from '@/utils/regionContext';
import Footer from '@/components/Footer';
import Head from 'next/head';
import {APP_CONFIG} from '@/config/version';

// 区域变化时换掉 key，页面因此重挂载，mount 里的取数 effect 会用新区域重新拉一遍。
// 这就是"切区域不整页 reload"的落点：语义等价于原来的 router.reload()，
// 但不重新下载整页资源，也不会先闪一下旧区域的数据
function PageShell({Component, pageProps}) {
    const {regionVersion} = useRegion();

    return (
        <>
            <Component key={regionVersion} {...pageProps}/>
            <Footer/>
        </>
    );
}

// 刻意不挂 @vercel/analytics 与 speed-insights：本项目不采集访问统计
export default function App({Component, pageProps}) {
    return (
        <ThemeProvider>
            <RegionProvider>
                <Head>
                    <meta name="viewport" content="width=device-width, initial-scale=1"/>
                    <meta name="description" content="让每个人都有自己的 Docker 私服"/>
                    <title>{`${APP_CONFIG.name} - Docker 镜像私服`}</title>
                </Head>
                <PageShell Component={Component} pageProps={pageProps}/>
            </RegionProvider>
        </ThemeProvider>
    );
}
