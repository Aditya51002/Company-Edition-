import toast from 'react-hot-toast';
import documentsApi from '../api/documents.api.js';

// Opens a document through a fresh signed URL. The tab is opened synchronously (inside the click)
// so popup blockers allow it, then pointed at the URL once the server returns it.
export async function openDocument(doc) {
  const tab = window.open('', '_blank');
  if (tab) tab.opener = null;
  try {
    const url = await documentsApi.download(doc.groupId, doc.id);
    if (tab) tab.location.href = url;
    else window.location.assign(url);
  } catch (error) {
    tab?.close();
    toast.error(error.response?.data?.message || 'Could not open the document');
  }
}

export default openDocument;
