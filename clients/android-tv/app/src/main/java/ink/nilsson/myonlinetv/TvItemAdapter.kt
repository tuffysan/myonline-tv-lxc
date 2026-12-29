package ink.nilsson.myonlinetv
import android.view.LayoutInflater
import android.view.ViewGroup
import androidx.recyclerview.widget.DiffUtil
import androidx.recyclerview.widget.ListAdapter
import androidx.recyclerview.widget.RecyclerView
import ink.nilsson.myonlinetv.databinding.ItemTvRowBinding

class TvItemAdapter(private val onClick:(TvItem)->Unit):ListAdapter<TvItem,TvItemAdapter.Holder>(DIFF) {
    companion object {
        private val DIFF=object:DiffUtil.ItemCallback<TvItem>(){
            override fun areItemsTheSame(a:TvItem,b:TvItem)=a.kind==b.kind&&a.key.ifBlank{a.id}==b.key.ifBlank{b.id}
            override fun areContentsTheSame(a:TvItem,b:TvItem)=a==b
        }
    }
    class Holder(val b:ItemTvRowBinding):RecyclerView.ViewHolder(b.root)
    override fun onCreateViewHolder(parent:ViewGroup,viewType:Int)=Holder(ItemTvRowBinding.inflate(LayoutInflater.from(parent.context),parent,false))
    override fun onBindViewHolder(h:Holder,position:Int){
        val row=getItem(position)
        h.b.title.text=listOf(row.number,row.title).filter(String::isNotBlank).joinToString("  ·  ")
        h.b.subtitle.text=row.subtitle
        h.b.root.setOnClickListener{val i=h.bindingAdapterPosition;if(i!=RecyclerView.NO_POSITION)onClick(getItem(i))}
    }
    fun replace(rows:List<TvItem>)=submitList(rows.toList())
}
