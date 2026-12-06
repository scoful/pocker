import {withAuth} from '@/utils/withAuth';
import {getSwrUsername, getSwrPassword} from '@/utils/swr';

// 下发 docker 登录指令。凭据由 AK/SK 在服务端推导，不再依赖 NEXT_PUBLIC_ 变量下发到浏览器。
const handler = async (req, res) => {
    if (req.method !== 'GET') {
        res.setHeader('Allow', ['GET']);
        return res.status(405).json({message: '方法不允许'});
    }

    const region = req.headers['x-region']; // 默认值由 withAuth 补齐

    try {
        const registry = `swr.${region}.myhuaweicloud.com`;
        const username = getSwrUsername(region);
        const password = getSwrPassword();

        res.status(200).json({
            success: true,
            data: {
                region,
                registry,
                username,
                password,
                command: `docker login ${registry} -u ${username} -p ${password}`
            }
        });
    } catch (error) {
        console.error('生成登录指令失败:', error);
        res.status(500).json({
            success: false,
            message: '生成登录指令失败',
            error: error.message
        });
    }
};

export default withAuth(handler);
