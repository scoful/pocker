import {withAuth} from '@/utils/withAuth';
import {getRepoTagSources} from '@/utils/github';

// 查询某仓库各标签的转存来源（标签列表页用它把标签名链回原始地址）。
// 来源来自中转仓库的 Actions 运行记录，只覆盖本站转存过的标签
const handler = async (req, res) => {
    if (req.method !== 'GET') {
        return res.status(405).json({message: '方法不允许'});
    }

    const {namespace, repository} = req.query;
    if (!namespace || !repository) {
        return res.status(400).json({success: false, message: 'namespace 和 repository 不能为空'});
    }

    try {
        const sources = await getRepoTagSources(namespace, repository);
        res.status(200).json({success: true, data: {sources}});
    } catch (error) {
        res.status(500).json({
            success: false,
            message: error.message
        });
    }
};

export default withAuth(handler);
