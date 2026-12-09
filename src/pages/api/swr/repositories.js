import {withAuth} from '@/utils/withAuth';
import {listRepositories, setSwrRegion} from '@/utils/swr';

// 页面与接口同源，浏览器不需要 CORS，刻意不挂跨域中间件
const handler = async (req, res) => {
    if (req.method !== 'GET') {
        res.setHeader('Allow', ['GET']);
        res.status(405).end(`Method ${req.method} Not Allowed`);
    } else {
        const page = parseInt(req.query.page) || 1;
        const pageSize = parseInt(req.query.pageSize) || 10;
        const offset = (page - 1) * pageSize;
        const namespace = req.query.namespace || "";
        const searchKey = req.query.searchKey || "";
        const access = req.query.access || "";

        // 从请求头获取region
        const region = req.headers['x-region']; // 默认值由 withAuth 补齐

        try {
            // 设置SWR客户端的region
            if (region) {
                setSwrRegion(region);
            }

            // SWR 接口本身不支持按公开/私有过滤：选择筛选时整表聚合后本地过滤，
            // 再切出当前页。个人版量级一般一页（100）拉完，50 页是保险丝
            if (access === 'public' || access === 'private') {
                const SWR_PAGE_SIZE = 100;
                let fetchOffset = 0;
                let all = [];
                while (all.length < 50 * SWR_PAGE_SIZE) {
                    const result = await listRepositories(namespace, {
                        limit: SWR_PAGE_SIZE,
                        offset: fetchOffset,
                        name: searchKey
                    });
                    const batch = Array.isArray(result.data) ? result.data : [];
                    all = all.concat(batch);
                    if (batch.length < SWR_PAGE_SIZE) break;
                    fetchOffset += SWR_PAGE_SIZE;
                }
                const filtered = all.filter(repo => access === 'public' ? repo.is_public === true : repo.is_public !== true);
                const repos = filtered.slice(offset, offset + pageSize);
                // 前端读 data[0].total_range 当总数；空列表读不到就是 0，恰好正确
                if (repos.length > 0) {
                    repos[0].total_range = filtered.length;
                }
                return res.status(200).json({success: true, data: repos});
            }

            const result = await listRepositories(namespace, {
                limit: pageSize,
                offset: offset,
                name: searchKey
            });
            res.status(200).json(result);
        } catch (error) {
            res.status(500).json({
                success: false,
                message: '获取仓库列表失败',
                error: error.message
            });
        }
    }
};

export default withAuth(handler); 